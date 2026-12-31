import type { HostProfile } from '../../host-catalog/host-profile'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { mobileConnectionPathLabel } from '../connection/mobile-connection-path-label'
import { skipsDirectEndpoint } from '../connection/undialable-direct-endpoint'

export function hostEndpointLabel(
  host: Pick<HostProfile, 'endpoint' | 'relay'>,
  t: Translate = translate
): string {
  // Only the relay reaches it, so its own address (127.0.0.1) says nothing here.
  if (skipsDirectEndpoint(host)) {
    return mobileConnectionPathLabel('relay', t)
  }
  try {
    const url = new URL(host.endpoint)
    if (!url.hostname) {
      return t('hosts.endpointLabel.unknown', 'Unknown endpoint')
    }
    return `${url.hostname}${url.port ? `:${url.port}` : ''}`
  } catch {
    return t('hosts.endpointLabel.unknown', 'Unknown endpoint')
  }
}
