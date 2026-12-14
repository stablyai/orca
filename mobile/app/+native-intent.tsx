// usePairingLinks owns a connect trip's "Open Orca" return and every orca://bot link; app/ has no route
// for either, so Expo Router would land on Unmatched Route after usePairingLinks already went Home.
import { parseBotLinkTarget } from '../src/bots/bot-link-target'
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'
import { loadHostCatalog } from '../src/host-catalog/host-store'
import { resolveHostIdForFingerprint } from '../src/notifications/payload-identity/push-host-fingerprint'

// orca://h/fp:<fingerprint>/… names a paired computer by its key, which links made off the phone can know.
const FINGERPRINT_HOST_LINK = /^(?:orca:\/\/)?\/?h\/fp:([^/?#]*)([^#]*)/

// Only fingerprint links wait for the host list; every other link stays synchronous.
export function redirectSystemPath({
  path
}: {
  path: string | null
}): string | null | Promise<string> {
  if (path === null || isConnectorReturnLink(path) || parseBotLinkTarget(path) !== null) {
    return null
  }
  const fingerprintLink = FINGERPRINT_HOST_LINK.exec(path)
  if (!fingerprintLink) {
    return path
  }
  const [, fingerprint, rest] = fingerprintLink
  return loadHostCatalog()
    .catch(() => [])
    .then((hosts) => {
      const hostId = resolveHostIdForFingerprint(fingerprint, hosts)
      return hostId ? `/h/${encodeURIComponent(hostId)}${rest}` : '/'
    })
}
