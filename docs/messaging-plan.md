# Messaging: plan

Draft for John's review, Dec 7, 2026. Companion to John's spec, "Broker App Messaging Module: v1 Spec" (Nov 19), which was written without seeing this code. Where the spec and this plan differ, this plan wins once John agrees it.

Messaging is a third tab on the home screen at brokers.vantageres.com, beside the Assistant (the conversation) and Email.

Items marked **Decided** were settled with John. Items marked **Proposed** are recommendations waiting for his yes or no. The questions are collected at the end.

## Branch and testing

- All messaging work goes on `claude/messaging`, started from `claude/spec-review-planning-8omcwd`. Nothing goes to `claude/spec-review-planning-8omcwd` until John says it's ready, because Vercel deploys that branch to the live site.
- Broker App fixes keep landing on `claude/spec-review-planning-8omcwd`. Merge them into this branch.
- Code lives apart: `src/app/messages/`, `src/app/api/messages/`, `src/lib/messages/`, `src/components/messages/`, plus database migrations in `supabase/migrations/`.
- Testing is local, against a Supabase development project. Vercel previews of this branch can't sign in with Monday, the same as for email.
- Rules (who can see what, the edit window, unread email timing, break-glass scope) are pure functions with unit tests on fixed dates, like the rest of the app. Database protections (the audit log can't be changed, the monitor's scope) get a small set of tests that run against the development project.

## What the spec assumed, and what the app really is

| Spec assumed | The app | Resolution |
| --- | --- | --- |
| "A database" for users, messages, versions and logs | Upstash Redis only, deliberately holding no records | **Decided:** Supabase Postgres, in a new project of its own |
| Photos in R2 (`r2_key`) | Next.js on Vercel; no file storage | **Proposed:** a private Supabase Storage bucket, so messages and photos sit with one vendor |
| An admin-managed user directory with roles | Users are identified by Monday user id from Monday sign-in. No user table. Admins are a list of ids (`OPERATIONS_MANAGER_IDS`) | **Proposed:** a `users` table keyed by Monday user id. Sign-in stays with Monday. Only people in the table with status active can use messaging |
| A service credential for the monitor, through an API endpoint | The email monitor is code in this same app | **Proposed:** a database function that is the only way to read for the monitor, under its own database role (see "Email monitor access") |
| Scheduled jobs every 15 minutes and daily | Vercel cron, already used by the email branch; Hobby allows only daily crons | Unread email on Vercel cron (needs the paid plan, as email does). **Proposed:** the purge runs inside Supabase (`pg_cron`), so it doesn't depend on Vercel |
| Sending email | The app sends no email today | **Proposed:** Resend (see "Unread email") |
| Photos about 2,000 px | `src/lib/photo-client.ts` already shrinks photos in the browser to 1,600 px JPEG | Reuse it with the edge size as a setting, 2,000 px for messages. HEIC is turned into JPEG by the same step |

## Decided

1. **Database: Supabase.** Vantage already has a Supabase organization for another app.
2. **A separate project for messaging** (for example `vantage-messaging`), not a schema inside the other app's project, so data, keys, backups and retention stay apart. Region: East US.
3. **Supabase Pro before the pilot.** The free plan has no backups and pauses idle projects. Building and testing can use the free plan.
4. **Sign-in stays with Monday.** Supabase's own login is not used.

## Proposed (for John to confirm)

1. **Server-only access.** The app's server talks to Supabase; the phone never does. No Supabase key is ever sent to the browser. Row level security is switched on with no rules for the public roles, so even a leaked public key reads nothing. Every check in the spec runs in the app's code, and the database adds its own limits where they matter most (audit log, purge, monitor).
2. **Least-privilege database roles**, created by the migrations:
   - `messaging_app`: what the app connects as. It can read and write messages, but has no right to change or delete audit log rows, delete messages or versions, or turn protections off.
   - `messaging_monitor`: can only call the monitor function. It can't read any table directly.
   - The owner role (`postgres`) is used only to run migrations, never by the app.
3. **Photos in a private Supabase Storage bucket**, served only through the app: the phone asks the app for a photo, the app checks membership and passes the image through. No public or signed links reach the phone.
4. **Users table keyed by Monday user id.** An admin adds a person by choosing them from the Monday account's people, then sets their role. Name and email come from Monday; phone and photo are optional. (Listing the account's people may need the `users:read` scope added to the Monday app, the way `teams:read` was.)
5. **Gate while building:** `MESSAGING_USERS`, Monday user ids allowed to see the tab, like `EMAIL_MONITOR_USERS`. Unset means nobody. After launch, an active user record is the gate.
6. **Unread email through Resend**, from an address such as `messages@vantageres.com`. It needs a few DNS records at GoDaddy (SPF and DKIM), and costs nothing at this volume. Resend can't read anyone's mailbox. The emails carry names and chat names only, never message text, so that's all Resend sees. The alternative is sending through Microsoft 365, which would need a mail-sending permission the email monitor's registration deliberately doesn't have.
7. **The purge runs in the database** (`pg_cron`, daily) as a single locked-down function: it deletes only what is past 7 years and not under a legal hold, and writes an audit entry with the count.
8. **Legal holds get their own table**, not a flag on each message (the spec's `messages.hold`), because a hold applies to a user or a conversation.
9. **The nightly write-once copy of the audit log** (the spec's "consider") goes to Azure Blob storage with an immutability policy, in Vantage's Microsoft tenant, in phase 3. Supabase Storage can't be made write-once.

## Data model

All times are stored as `timestamptz` (UTC) and shown in Eastern time. Ids are generated by the database.

| Table | Key fields | Notes |
| --- | --- | --- |
| `users` | id, monday_user_id (unique), name, email, phone, photo_key, role (broker, staff, admin), status (active, deactivated), created_by, created_at, deactivated_at | Role and status changes are audit-logged |
| `conversations` | id, type (dm, group, set_all, set_brokers, set_admin), name, created_by, created_at | One row each for All, Brokers and Admin, made by the first migration |
| `members` | conversation_id, user_id, joined_at, left_at, muted, archived, last_read_seq | `left_at` only for ad hoc groups. A one-on-one is unique per pair of users |
| `messages` | id, conversation_id, sender_id, body (≤ 1,000 characters, checked by the database too), created_at, edited_at, deleted_at, seq | `seq` comes from one sequence and changes on every send, edit or delete; polling asks "what changed after seq N" |
| `message_versions` | message_id, body, saved_at | Written by a trigger on every edit, so no code path can edit without keeping the old text |
| `attachments` | id, message_id, storage_key, width, height, bytes | Up to 4 per message |
| `mentions` | message_id, user_id | Stored as user ids |
| `legal_holds` | id, target_type (user, conversation), target_id, reason, placed_by, placed_at, released_by, released_at | |
| `access_requests` | id, requester_id, user_ids, conversation_id, from_date, to_date, reason_category, reason_text, status, approver_id, decided_at, expires_at, notify, notify_waiver_reason | A date range is required. Requester and approver must differ (checked in the database too) |
| `audit_log` | id, at, actor_id, action, request_id, target, detail | Append-only: a trigger refuses every update and delete, and `messaging_app` has no right to either |
| `monitor_reads` | broker_id, from_seq, to_seq, message_count, at | Written by the monitor function itself |
| `settings` | user_id, unread_email, chat_scanning | |
| `disclosures` | version, text, published_at | The notice text, versioned |
| `disclosure_acceptances` | user_id, version, accepted_at | |
| `unread_email_log` | user_id, sent_at | So each user gets at most one email per 2-hour window |

Search uses Postgres full-text search: a generated search column on `messages.body` with an index.

Changes from the spec's table list: `last_read_at` becomes `last_read_seq` (a counter can't be thrown off by clocks), `hold` becomes `legal_holds`, `r2_key` becomes `storage_key`, and the disclosure, holds and unread-email tables are added.

## How each part works

**Who sees what.** Every user-facing query goes through one module (`src/lib/messages/access.ts`) that returns only conversations the user is a member of and leaves out deleted messages. Route handlers never write their own queries for messages. Members of a group see its history from before they joined, as the spec says.

**Set groups.** When an admin adds, deactivates or changes a user's role, the same transaction updates All, Brokers and Admin membership. A deactivated user's messages stay; they lose access at their next request.

**Sending.** The server checks membership, length (1,000), up to 4 photos and the mentioned users (members of that conversation only), then saves the message, photos and mentions in one transaction.

**Photos.** The phone shrinks each photo (2,000 px JPEG), asks the app to send it, and the app stores it in the private bucket under a random key. Each request carries one photo, staying well under Vercel's 4.5 MB limit. A photo is viewed through `/api/messages/photo/[id]`, which checks membership first.

**Edit and delete.** Edits are allowed for 15 minutes, checked by the server. The trigger keeps every earlier version. Delete sets `deleted_at`; others see "message deleted"; the text and photos stay for the record.

**Polling.** One endpoint, `GET /api/messages/updates?after=<seq>`, returns unread counts for every conversation and the changed messages in the open one. The phone calls it every 5 seconds with a chat open and every 25 seconds elsewhere in the app, and stops while the app is in the background. At Vantage's size this is well inside Vercel Pro's included usage.

**Unread email.** A Vercel cron every 15 minutes finds users with a one-on-one message or an @mention unread for 2 hours or more, skips anyone emailed in the last 2 hours, anyone who turned it off, and the hours 8 pm to 7 am Eastern, and sends one email per user. The email lists who and which chat, with a link into the app, never the message text. It uses the same `CRON_SECRET` check as the email branch's cron.

**Search.** Full-text search across the user's own conversations, with filters for person, conversation and date range. Deleted messages never appear. A result opens the conversation at that message.

**Disclosure.** Before a user's first use, the tab shows the notice; nothing else opens until they accept. The version and acceptance date are stored. A new version of the notice asks again.

**Break-glass (phase 3).** Admin screens under `/admin/messages`: request (people or a conversation, a required date range, a reason category and explanation), approve or decline by a different admin, notify, read-only view for 48 hours, PDF export with the request header, and the audit log viewer. Every step writes to the audit log. Notice to the people involved goes in the app and by email, unless the approver withholds it with a logged reason.

**Email monitor access (phase 4).** The monitor reads chat only through `monitor_messages(broker_id, after_seq)`, a database function that returns messages from conversations that broker is a member of, never deleted ones, only when that broker's chat scanning is on, and writes a `monitor_reads` row on every call. The monitor connects as `messaging_monitor`, which can do nothing else. Chat text sent to Claude follows the app's existing rules: no training, no retention, nothing from prompts or answers in the app's logs (`build-plan.md`, "Claude API data settings").

**Logs.** The app's own logs carry status codes, counts, timing and ids only. Never message text, names or email addresses.

## Where this branch meets the email branch

Three files will be edited by both branches:

1. **The home tabs.** The email branch built the tab bar in `src/components/email/HomeTabs.tsx` and changed `src/app/page.tsx` to use it. Messaging needs a third tab there.
2. **`vercel.json`.** The email branch added its cron there; messaging adds a second one.
3. **`README.md`.** Both add rows to the settings table.

**Proposed:** until the tab bar is on the live branch, messaging is built as its own page at `/messages` (behind `MESSAGING_USERS`), so it can be tried without the tabs. Adding the third tab is the last step of phase 1. If messaging is ready first, move `HomeTabs` to `src/components/HomeTabs.tsx` on the live branch as a small change, with the Email tab still hidden behind `EMAIL_MONITOR_USERS`. Both branches then build on the shared file.

Nothing in messaging changes sign-in, the session or the Monday client.

## Prerequisites outside the code (John)

1. **Supabase.** Create a development project in the Vantage organization (free plan is fine for now). Put its connection details in `.env.local` yourself, never in chat:
   - `MESSAGING_DATABASE_URL`: the pooled connection string (Project → Connect → Transaction pooler). After the first migration, this switches to the `messaging_app` role's login.
   - `MESSAGING_SUPABASE_URL` and `MESSAGING_SUPABASE_SECRET_KEY`: for photo storage only, used by the server.
   - Before the pilot: upgrade to Pro and create the production project the same way, with its settings in Vercel.
2. **Vercel paid plan,** before unread email runs (the email monitor needs it too). Also make the Vercel and Supabase accounts a Vantage team with Leor as a second owner, so the record doesn't depend on one login.
3. **Resend** (phase 2): an account, and the DNS records it asks for added at GoDaddy.
4. **Azure Blob storage** with an immutability policy (phase 3), for the audit log copy.
5. **Counsel reviews the disclosure notice** before the pilot, since pilot messages are real records.

## Build order

Each step is tried locally and reviewed by John before the next.

1. **This plan.**
2. **Phase 1: core chat** (enough for the pilot).
   1. Migrations: every table above, the roles, the audit-log and version triggers, row level security, the three set groups. The full record schema goes in now, even for features that come later, so the record has no gaps.
   2. Directory and roles: the admin screen to add, edit and deactivate users, set-group membership.
   3. Disclosure screen.
   4. Conversation list (latest first, unread counts, muted lower), one-on-ones, ad hoc groups (name, add people, leave), set groups.
   5. Messages: send, 1,000-character limit with a counter, photos, links, date dividers, Eastern time, edit within 15 minutes, delete.
   6. Polling.
   7. The third tab on the home screen.
3. **Phase 2:** search, @mentions with the picker, unread email, the user's settings (unread email on or off).
4. **Phase 3:** break-glass screens and PDF export, legal holds, the daily purge, the write-once audit copy.
5. **Phase 4,** on the email branch: monitor task capture through `monitor_messages`, the broker's view of what the monitor found, and turning chat scanning off.

## Questions for John

1. **Staff without Monday.** Sign-in is through Monday, so anyone without a Monday seat can't use messaging. Does every staff member who should be in the directory have one?
2. **Group requests without an @mention** (the spec's open item). Only matters in phase 4.
3. **Releasing a legal hold.** Can one admin release it, or should release need a second admin, like break-glass?
4. **The proposals above,** in particular Supabase Storage for photos, Resend for unread email, and the purge running inside the database.
