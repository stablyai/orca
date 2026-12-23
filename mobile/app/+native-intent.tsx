// usePairingLinks owns a connect trip's "Open Orca" return and every orca://bot link; app/ has no route
// for either, so Expo Router would land on Unmatched Route after usePairingLinks already went Home.
import { parseBotLinkTarget } from '../src/bots/bot-link-target'
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'
import { isIncomingShareUrl } from '../src/share/incoming-share'

// useIncomingShareIntake likewise owns the share marker link.
export function redirectSystemPath({ path }: { path: string | null }): string | null {
  return path !== null &&
    (isConnectorReturnLink(path) || parseBotLinkTarget(path) !== null || isIncomingShareUrl(path))
    ? null
    : path
}
