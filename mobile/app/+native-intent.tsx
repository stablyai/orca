// usePairingLinks owns a connect trip's "Open Orca" return and every orca://bot link; app/ has no route
// for either, so Expo Router would land on Unmatched Route after usePairingLinks already went Home.
import { isSignInReturn } from '../src/account/sign-in-page'
import { signInServiceUrl } from '../src/account/sign-in-service-url'
import { parseBotLinkTarget } from '../src/bots/links/bot-link-target'
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'
import { isIncomingShareUrl } from '../src/share/incoming-share'

// useIncomingShareIntake likewise owns the share marker link.
export function redirectSystemPath({ path }: { path: string | null }): string | null {
  // A sign-in's return holds a one-time code, so it never becomes a route; usePairingLinks takes it.
  if (path !== null && signInServiceUrl !== null && isSignInReturn(path)) {
    return null
  }
  return path !== null &&
    (isConnectorReturnLink(path) || parseBotLinkTarget(path) !== null || isIncomingShareUrl(path))
    ? null
    : path
}
