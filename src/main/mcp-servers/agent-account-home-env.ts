// The environment an agent's chat launches with on an account, as far as it decides which config
// files the agent reads.
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { claudeConfigDirEnvPatch } from '../claude/structured/launch/claude-config-dir-pin'

/** `base` with `accountHome` applied as the agent's launch applies it; `base` when that fails. */
export function agentAccountHomeEnv(
  agent: string,
  accountHome: AgentSessionAccountHome | null,
  base: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  if (!accountHome) {
    return base
  }
  const spec = acpLaunchSpecFor(agent)
  if (spec) {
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
  if (isLegacyAgentSessionAccountHome(accountHome)) {
    return agent === 'claude'
      ? { ...base, ...claudeConfigDirEnvPatch(accountHome.path, { env: base }) }
      : { ...base, [accountHome.variable]: accountHome.path }
  }
  return base
}
