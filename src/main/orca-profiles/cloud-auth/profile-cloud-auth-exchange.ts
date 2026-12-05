import type { ActiveOrcaProfileState } from '../profile-index-store'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { exchangeOrcaCloudAuthCode } from './profile-cloud-client'
import { beginOrcaCloudPkceFlow, type OrcaCloudBrowserReturn } from './profile-cloud-pkce'
import { setOrcaCloudSignInLink } from './profile-cloud-sign-in-progress'
import { exchangeKtIdentityForProfile } from '../kt-identity/kt-identity-profile-connection'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import type * as connectAttempts from './profile-cloud-connect-attempts'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

export type OrcaProfileAuthExchange = {
  exchange: OrcaCloudSessionExchangeResponse
  respondToBrowser?: OrcaCloudBrowserReturn['respond']
}

export async function exchangeCurrentOrcaProfileForSignIn(input: {
  config: OrcaCloudAuthConfig
  userDataPath: string
  active: ActiveOrcaProfileState
  attempt: ReturnType<typeof connectAttempts.beginCloudConnectAttempt>
  signal: AbortSignal
  openBrowser: (url: string) => Promise<void>
}): Promise<OrcaProfileAuthExchange> {
  if (input.config.provider === 'kt-identity') {
    const exchange = await exchangeKtIdentityForProfile({
      config: input.config,
      attempt: input.attempt,
      signal: input.signal,
      openBrowser: input.openBrowser
    })
    return { exchange }
  }
  const code = await beginOrcaCloudPkceFlow(input.config, input.active.profile.id, {
    openBrowser: input.openBrowser,
    signal: input.signal,
    onAuthorizeUrl: (link) => setOrcaCloudSignInLink(input.attempt, link)
  })
  const exchange = await exchangeOrcaCloudAuthCode(input.config, {
    ...code,
    localProfileId: input.active.profile.id,
    machineId: await loadOrCreateHostInstallationId(input.userDataPath).catch(() => null)
  })
  return { exchange, respondToBrowser: code.respond }
}
