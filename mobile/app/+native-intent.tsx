// usePairingLinks owns a connect trip's "Open Orca" return and every orca://bot link; app/ has no route
// for either, so Expo Router would push Unmatched Route over the screen the link opened from.
import { isSignInReturn } from '../src/account/sign-in-page'
import { signInServiceUrl } from '../src/account/sign-in-service-url'
import { extractPairingCodeFromUrl } from '../src/pairing/pairing'
import { parseBotLinkTarget } from '../src/bots/links/bot-link-target'
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'

export function redirectSystemPath({
  path,
  initial
}: {
  path: string | null
  initial: boolean
}): string | null {
  // usePairingLinks opens it on a running app; Expo's own /pair would stack a second confirm screen.
  if (path !== null && !initial && extractPairingCodeFromUrl(path) !== null) {
    return null
  }
  // A sign-in's return holds a one-time code, so it never becomes a route; usePairingLinks takes it.
  if (path !== null && signInServiceUrl !== null && isSignInReturn(path)) {
    return null
  }
  return path !== null && (isConnectorReturnLink(path) || parseBotLinkTarget(path) !== null)
    ? null
    : path
}
