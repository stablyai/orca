import type { ConnectCurrentOrcaProfileResult } from '../../../shared/orca-profiles/orca-profiles'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { exchangeOrcaCloudAuthCode } from './profile-cloud-client'
import type { OrcaCloudAuthorizationCode } from './profile-cloud-pkce'
import { getCurrentOrcaProfileAuthStatus } from './profile-cloud-service'
import { cloudConnectionResult } from './profile-cloud-connection-result'
import * as connectAttempts from './profile-cloud-connect-attempts'
import {
  commitExchangedCloudSession,
  type CloudSessionCommitGuards
} from '../cloud-session/profile-cloud-session-commit'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

/** Redeems a code whose browser leg ran on another device; the verifier never left this host. */
export async function signInCurrentOrcaProfileWithCode(
  userDataPath: string,
  config: OrcaCloudAuthConfig,
  code: OrcaCloudAuthorizationCode | OrcaCloudSessionExchangeResponse,
  guards: CloudSessionCommitGuards = {}
): Promise<ConnectCurrentOrcaProfileResult> {
  const active = ensureActiveOrcaProfile(userDataPath)
  const attempt = connectAttempts.beginCloudConnectAttempt()
  const auth = () => getCurrentOrcaProfileAuthStatus(userDataPath)
  let exchange: Awaited<ReturnType<typeof exchangeOrcaCloudAuthCode>>
  if ('accessToken' in code) {
    exchange = code
  } else {
    if (config.provider === 'kt-identity') {
      return {
        status: 'failed',
        auth: auth(),
        error: 'KT Identity sign-in uses device approval, not an Orca Cloud authorization code.'
      }
    }
    try {
      exchange = await exchangeOrcaCloudAuthCode(config, {
        ...code,
        localProfileId: active.profile.id,
        // Created if missing: a first sign-in may come before anything else wrote it.
        machineId: await loadOrCreateHostInstallationId(userDataPath).catch(() => null)
      })
    } catch (error) {
      return {
        status: 'failed',
        auth: auth(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }
  const outcome = await commitExchangedCloudSession({
    config,
    profileId: active.profile.id,
    userDataPath,
    attempt,
    exchange,
    guards
  })
  return cloudConnectionResult(outcome, auth)
}
