import {
  cleanCloudServiceOrigin as cleanOrigin,
  cleanCloudServiceUrl as cleanUrl
} from '../../../shared/network/cloud-service-url'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'

const PRODUCTION_IDENTITY_ORIGIN = 'https://login.ktyun.cc'

export function resolveKtIdentityCloudAuthConfig(
  env: NodeJS.ProcessEnv,
  packaged: boolean
): { configured: true; config: OrcaCloudAuthConfig } | { configured: false; setupMessage: string } {
  const allowLoopbackHttp = !packaged
  const configuredOrigin = env.KT_IDENTITY_BASE_URL?.trim()
  const apiBaseUrl = configuredOrigin
    ? cleanOrigin(configuredOrigin, allowLoopbackHttp)
    : PRODUCTION_IDENTITY_ORIGIN
  if (!apiBaseUrl) {
    return { configured: false, setupMessage: 'KT Identity requires a valid HTTPS origin.' }
  }
  const endpoint = (path: string): string => new URL(path, `${apiBaseUrl}/`).toString()
  const optionalUrl = (value: string | undefined): string | null =>
    value?.trim() ? cleanUrl(value, allowLoopbackHttp) : null
  const optionalOrigin = (value: string | undefined): string | null =>
    value?.trim() ? cleanOrigin(value, allowLoopbackHttp) : null
  if (
    (env.ORCA_CLOUD_CAPABILITIES_URL?.trim() && !optionalUrl(env.ORCA_CLOUD_CAPABILITIES_URL)) ||
    (env.ORCA_CLOUD_RELAY_TOKEN_URL?.trim() && !optionalUrl(env.ORCA_CLOUD_RELAY_TOKEN_URL)) ||
    (env.ORCA_CLOUD_CONNECTOR_TOKEN_URL?.trim() &&
      !optionalUrl(env.ORCA_CLOUD_CONNECTOR_TOKEN_URL)) ||
    (env.ORCA_RELAY_URL?.trim() && !optionalOrigin(env.ORCA_RELAY_URL))
  ) {
    return {
      configured: false,
      setupMessage: 'The KT Orca cloud configuration has an invalid URL.'
    }
  }
  return {
    configured: true,
    config: {
      provider: 'kt-identity',
      apiBaseUrl,
      authorizeEndpoint: apiBaseUrl,
      sessionEndpoint: endpoint('/identity/v1/device/sessions'),
      refreshEndpoint: endpoint('/identity/v1/device/token/refresh'),
      capabilitiesEndpoint:
        optionalUrl(env.ORCA_CLOUD_CAPABILITIES_URL) ??
        'https://orca-cloud.ktyun.cc/v1/desktop/auth/capabilities',
      profileEndpoint: endpoint('/identity/v1/account/me'),
      orgEndpoint: endpoint('/identity/v1/account/me'),
      logoutEndpoint: endpoint('/identity/v1/device/device-sessions'),
      relayTokenEndpoint: optionalUrl(env.ORCA_CLOUD_RELAY_TOKEN_URL) ?? '',
      connectorTokenEndpoint: optionalUrl(env.ORCA_CLOUD_CONNECTOR_TOKEN_URL) ?? '',
      relayDirectorUrl: optionalOrigin(env.ORCA_RELAY_URL) ?? '',
      clientId: env.ORCA_CLOUD_CLIENT_ID?.trim() || 'orca-desktop',
      scope: ''
    }
  }
}
