import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import type { AcpPreparedAccount } from '../../acp/launch/acp-launch-contract'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import { AgentSessionAcquisitionRefusal } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { AntigravityProfileMismatchError } from '../accounts/native-account-profile'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../accounts/agy-account-selection'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import { envSelectsAgyAdcAuth } from '../chat/antigravity-chat-credential'
import { agyHomeCanAuthWithoutGoogleLogin } from '../login/agy-non-google-auth'
import { requireSavedAgyVersion } from '../antigravity-cli-version'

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
  return key ? { key, target: key } : undefined
}

export async function prepareChatProfile(
  account: AcpPreparedAccount | undefined,
  version?: string
) {
  if (!privateAntigravityAccountsEnabled() || !account || 'foreign' in account || !account.key) {
    return undefined
  }
  requireSavedAgyVersion(version, undefined, (check) =>
    AgentCliInstallationError.tooOld('antigravity', check)
  )
  const { getAntigravityAccountService } = await import('../accounts/native-account-host')
  const service = await getAntigravityAccountService({ runtime: 'host' })
  try {
    return await service.prepareProfile(account.key, 'chat')
  } catch (error) {
    if (!(error instanceof AntigravityProfileMismatchError)) {
      throw error
    }
    const refusal = new AgentSessionAcquisitionRefusal(error.message, 'notSignedIn', 'managed')
    const detail = providerDiagnostic(error.message, 'person')
    throw detail ? withProviderDiagnostic(refusal, detail) : refusal
  }
}

export const profileSessionEnv = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }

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
  if (!(await checkAgyTerminalVersion(program, prefix, args, env, cwd))) {
    throw new Error('Orca could not check the agy version for this saved account.')
  }
  const gemini = join(homedir(), '.gemini')
  const home = dirname(join(gemini, profile.appData))
  return {
    env: { ...env, ...privateTaskEnv(home) },
    args: ['--gemini_dir', gemini, '--app_data_dir', profile.appData]
  }
}
