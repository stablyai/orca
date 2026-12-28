// The environment an agent's chat launches with on an account, as far as it decides which config
// files the agent reads.
import { resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { claudeConfigDirEnvPatch } from '../claude/structured/launch/claude-config-dir-pin'
import { profileOfDataHome } from '../managed-data-accounts/profile-sign-in-marks'
import { getManagedDataAccountService } from '../managed-data-accounts/service'

/** `base` with `accountHome` applied as the agent's launch applies it; `base` when that fails. */
export function agentAccountHomeEnv(
  agent: string,
  accountHome: AgentSessionAccountHome | null,
  base: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  if (!accountHome) {
    return base
  }
  if (isLegacyAgentSessionAccountHome(accountHome)) {
    if (agent === 'claude') {
      return { ...base, ...claudeConfigDirEnvPatch(accountHome.path, { env: base }) }
    }
    if (agent === 'muse' && hasAppEnvironment()) {
      try {
        const root = resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
        const profileId = profileOfDataHome('muse', accountHome.path, root)
        if (profileId) {
          return {
            ...base,
            ...getManagedDataAccountService().environmentForAccount('muse', profileId)
          }
        }
      } catch {
        // Fall through to the plain XDG_DATA_HOME overlay when profile lookup fails.
      }
    }
    return { ...base, [accountHome.variable]: accountHome.path }
  }
  const spec = acpLaunchSpecFor(agent)
  if (!spec) {
    return base
  }
  try {
    const defined: Record<string, string> = {}
    for (const [key, value] of Object.entries(base)) {
      if (value !== undefined) {
        defined[key] = value
      }
    }
    const env = spec.account.environment(accountHome, defined)
    for (const key of spec.scrubEnvironment?.(env, base) ?? []) {
      delete env[key]
    }
    return env
  } catch {
    return base
  }
}
