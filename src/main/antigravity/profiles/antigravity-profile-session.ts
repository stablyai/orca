import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'
import type { AcpPreparedAccount } from '../../acp/launch/acp-launch-contract'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../accounts/agy-account-selection'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import { envSelectsAgyAdcAuth } from '../chat/antigravity-chat-credential'
import { agyHomeCanAuthWithoutGoogleLogin } from '../login/agy-non-google-auth'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'

/** A chat keeps its history home. Only its next process follows the host selection. */
export async function privateChatAccount(
  env: Readonly<Record<string, string>>,
  envToDelete?: readonly string[],
  business = false
): Promise<AcpPreparedAccount | undefined> {
  if (!privateAntigravityAccountsEnabled()) {
    return undefined
  }
  const child = resolveProviderChildEnv({ env, envToDelete }, process.env)
  if (
    envSelectsAgyAdcAuth(child) ||
    (!business && (await agyHomeCanAuthWithoutGoogleLogin(antigravityUserHome(child), child)))
  ) {
    return { foreign: true }
  }
  const key = await AGY_HOST_SELECTION.atLaunch()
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
  if (!version || !hasReachedAppVersion(version, AGY_ISOLATION_MINIMUM_VERSION)) {
    throw new Error(
      `Update agy to ${AGY_ISOLATION_MINIMUM_VERSION} or newer to use saved accounts.`
    )
  }
  const { getAntigravityAccountService } = await import('../accounts/native-account-host')
  const service = await getAntigravityAccountService({ runtime: 'host' })
  return service.prepareProfile(account.key)
}

export const profileSessionEnv = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }

export function captureAgyTaskSelection(agent: string) {
  if (agent !== 'antigravity' || !privateAntigravityAccountsEnabled()) {
    return undefined
  }
  const revision = AGY_HOST_SELECTION.selectionRevision()
  return { revision, stale: () => revision !== AGY_HOST_SELECTION.selectionRevision() }
}

export function privateTaskEnv(home: string) {
  return { ...profileSessionEnv, HOME: home, USERPROFILE: home, AGY_UNIFIED_LOGIN: '1' }
}

export async function privateHeadlessTask(
  program: string,
  prefix: string[],
  args: string[],
  cwd: string,
  environment?: NodeJS.ProcessEnv
) {
  if (!privateAntigravityAccountsEnabled()) {
    return
  }
  const env = environment ?? processEnvWithoutAgentSession()
  if (
    envSelectsAgyAdcAuth(env) ||
    (env.HOME && env.HOME !== homedir()) ||
    env.ANTIGRAVITY_APP_DATA_DIR ||
    env.ANTIGRAVITY_GEMINI_DIR ||
    env.ANTIGRAVITY_CONFIG_REL_DIR ||
    env.JETSKI_APP_DATA_DIR ||
    env.JETSKI_OAUTH_TOKEN
  ) {
    return
  }
  const { terminalProfile } = await import('./agy-terminal-profile')
  const profile = await terminalProfile(env)
  if (!profile) {
    return
  }
  const { checkAgyTerminalVersion } = await import('../antigravity-cli-version')
  await checkAgyTerminalVersion(program, prefix, args, env, cwd)
  const gemini = join(homedir(), '.gemini')
  const home = dirname(join(gemini, profile.appData))
  return {
    env: { ...env, ...privateTaskEnv(home) },
    args: ['--gemini_dir', gemini, '--app_data_dir', profile.appData],
    stale: () => profile.revision !== AGY_HOST_SELECTION.selectionRevision()
  }
}
