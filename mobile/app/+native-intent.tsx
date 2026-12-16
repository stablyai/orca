// usePairingLinks owns a connect trip's "Open Orca" return and every orca://bot link; app/ has no route
// for either, so Expo Router would land on Unmatched Route after usePairingLinks already went Home.
import { isEnterpriseReturn } from '../src/enterprise/identity-browser'
import { parseBotLinkTarget } from '../src/bots/bot-link-target'
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'

export function redirectSystemPath({ path }: { path: string | null }): string | null {
  return path !== null &&
    (isEnterpriseReturn(path) || isConnectorReturnLink(path) || parseBotLinkTarget(path) !== null)
    ? null
    : path
}
