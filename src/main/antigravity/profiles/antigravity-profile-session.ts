import type { AcpPreparedAccount } from '../../acp/launch/acp-launch-contract'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../accounts/agy-account-selection'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import { envSelectsAgyAdcAuth } from '../chat/antigravity-chat-credential'
import { agyHomeCanAuthWithoutGoogleLogin } from '../login/agy-non-google-auth'
import { hasReachedAppVersion, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'

/** A chat keeps its history home. Only its next process follows the host selection. */
export async function privateChatAccount(
  env: Readonly<Record<string, string>>,
  envToDelete?: readonly string[],
  business = false
): Promise<AcpPreparedAccount | undefined> {
  if (!privateAntigravityAccountsEnabled()) {
    return undefined
  }
  const key = await AGY_HOST_SELECTION.atLaunch()
  if (!key) {
    return undefined
  }
  const child = resolveProviderChildEnv({ env, envToDelete }, process.env)
  if (
    envSelectsAgyAdcAuth(child) ||
    (!business && (await agyHomeCanAuthWithoutGoogleLogin(antigravityUserHome(child), child)))
  ) {
    return { foreign: true }
  }
  return { key, target: key }
}

export async function prepareChatProfile(
  account: AcpPreparedAccount | undefined,
  version?: string
) {
  if (!privateAntigravityAccountsEnabled() || !account || 'foreign' in account || !account.key) {
    return undefined
  }
  const { AGY_ISOLATION_MINIMUM_VERSION } = await import('./agy-isolation-capability')
  if (!version || !isValidAppVersion(version)) {
    throw new Error('Orca could not check the agy version for this saved account.')
  }
  if (!hasReachedAppVersion(version, AGY_ISOLATION_MINIMUM_VERSION)) {
    throw new Error(
      `Update agy to ${AGY_ISOLATION_MINIMUM_VERSION} or newer to use saved accounts.`
    )
  }
  const { getAntigravityAccountService } = await import('../accounts/native-account-host')
  const service = await getAntigravityAccountService({ runtime: 'host' })
  return service.prepareProfile(account.key, 'chat')
}

export const profileSessionEnv = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
