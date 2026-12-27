import { translate, type Translate } from '../../i18n/mobile-i18n'

export function hostEndpointLabel(endpoint: string, t: Translate = translate): string {
  try {
    const url = new URL(endpoint)
    if (!url.hostname) {
      return t('hosts.endpointLabel.unknown', 'Unknown endpoint')
    }
    return `${url.hostname}${url.port ? `:${url.port}` : ''}`
  } catch {
    return t('hosts.endpointLabel.unknown', 'Unknown endpoint')
  }
}
