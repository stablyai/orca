import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { requiresExplicitCloudServiceUrl } from '../orca-profiles/cloud-auth/profile-cloud-server-preferences'
import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'
import type { ConnectorCloudOptions } from './connector-cloud-options'
import { connectorAccount, desktopConnectorCredentials } from './connector-token-mint'

/** The connector's account and credentials, read per call so they follow cloud server switches. */
export function connectorCloudAccount(
  userDataPath: string,
  isPackaged: boolean
): Pick<ConnectorCloudOptions, 'account' | 'mintFor' | 'signIn'> {
  const explicitOrigin = cleanCloudServiceOrigin(process.env.ORCA_CONNECTOR_URL, !isPackaged)
  // A custom cloud server has no connector service unless ORCA_CONNECTOR_URL names one.
  const usableConfig = () => {
    const current = getOrcaCloudAuthConfig()
    return current.configured && !requiresExplicitCloudServiceUrl(current.config, explicitOrigin)
      ? current.config
      : null
  }
  return {
    account: () => (usableConfig() ? connectorAccount(userDataPath) : null),
    ...desktopConnectorCredentials(usableConfig, userDataPath)
  }
}
