import { NextResponse } from "next/server";
import { getSession, requireBroker, safePath } from "@/lib/session";

// Pages can't update the sign-in cookie, so an expiring Monday token is
// renewed here and the browser goes back where it was. If Monday won't renew
// it (the sign-in is too old, or was revoked), the dead cookie is cleared, so
// the sign-in page shows instead of sending the browser round in a loop.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const safeNext = safePath(url.searchParams.get("next"));
  const signedIn = await requireBroker();
  if (!signedIn) (await getSession()).destroy();
  return NextResponse.redirect(new URL(signedIn ? safeNext : "/signin", url));
}
