import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { accountCapacity } from '../../../shared/agent-accounts/account-capacity'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { RuntimeAccountServices } from '../../runtime/agent-session/environment/runtime-account-services'
import {
  CAPACITY_UNAVAILABLE,
  capacityRoutingEnabled,
  type CapacityRoutingSettings
} from './capacity-account-routing'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../runtime/agent-session/launch/structured-agent-launch-support'

export async function assertGeminiCapacityLaunchEnvironment(
  provider: string,
  settings: Parameters<typeof resolveHostStructuredAgentLaunchEnvironment>[1] &
    CapacityRoutingSettings
): Promise<void> {
  if (provider === 'gemini' && capacityRoutingEnabled(settings, provider)) {
    assertGeminiCapacityEnvironment(
      await resolveHostStructuredAgentLaunchEnvironment(provider, settings)
    )
  }
}

export function assertGeminiCapacityEnvironment(env: NodeJS.ProcessEnv): void {
  if (
    [
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'GOOGLE_GENAI_USE_VERTEXAI',
      'GOOGLE_APPLICATION_CREDENTIALS'
    ].some((key) => env[key]?.trim()) ||
    (env.GEMINI_CLI_HOME && env.GEMINI_CLI_HOME !== homedir()) ||
    (env.HOME && env.HOME !== homedir())
  ) {
    throw new Error(
      'Gemini capacity routing cannot use API billing or a different Google account home.'
    )
  }
}

/** Gemini polling reads the system OAuth login; never apply that allowance to an API key or another home. */
export async function resolveGeminiCapacityHome(
  services: RuntimeAccountServices,
  record: AgentSessionRecord | undefined,
  assertCurrent: () => void
) {
  const home = homedir()
  if (
    record?.location.wslDistro ||
    (record && agentSessionAccountHomePath(record.accountHome) !== home)
  ) {
    throw new Error('Gemini capacity routing requires the execution host’s default Google login.')
  }
  const settings: unknown = JSON.parse(
    await readFile(join(home, '.gemini', 'settings.json'), 'utf8')
  )
  if (
    !settings ||
    typeof settings !== 'object' ||
    !('security' in settings) ||
    !settings.security ||
    typeof settings.security !== 'object' ||
    !('auth' in settings.security) ||
    !settings.security.auth ||
    typeof settings.security.auth !== 'object' ||
    !('selectedType' in settings.security.auth) ||
    settings.security.auth.selectedType !== 'oauth-personal'
  ) {
    throw new Error('Sign Gemini in with Google before using subscription capacity routing.')
  }
  const reading = (await services.rateLimits.getState()).gemini
  assertCurrent()
  if (accountCapacity(reading, undefined, Date.now()).status !== 'available') {
    throw new AgentSessionPreSpawnError(new Error(CAPACITY_UNAVAILABLE), {
      reason: 'accountCapacityUnavailable'
    })
  }
  return { variable: 'GEMINI_CLI_HOME', path: home }
}
