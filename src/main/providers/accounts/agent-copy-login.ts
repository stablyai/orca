import { findAgentCopy, type AgentCopySettings } from '#shared/agent-launch/catalog/agent-copies'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { claudeCopyAccountEnv } from '../../claude-accounts/profiles/routing/claude-copy-account-env'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from '../../claude/structured/lifecycle/claude-structured-acquisition-message'

export function claudeNonSubscriptionEnv(env: NodeJS.ProcessEnv): boolean {
  return CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => isNonSubscriptionEnvInUse(name, env[name]))
}

export function claudeCopyHasOwnLogin(
  env: Readonly<Record<string, string>>,
  isWsl = false
): boolean {
  return (
    !!claudeCopyAccountEnv(env, undefined, isWsl) ||
    claudeNonSubscriptionEnv(overlayEnvironmentVariables({}, env, process.platform))
  )
}

export function chatCopyHasOwnLogin(
  settings: () => Pick<AgentCopySettings, 'agentCopies'>,
  { provider, agentCopy }: Pick<AgentSessionRecord, 'provider' | 'agentCopy'>,
  home: AgentSessionAccountHome
): boolean {
  if (!agentCopy || (provider !== 'claude' && provider !== 'codex')) {
    return false
  }
  const copy = findAgentCopy(settings(), agentCopy)
  if (copy?.agent !== provider || !copy.env) {
    return false
  }
  if (provider === 'claude') {
    return claudeCopyHasOwnLogin(copy.env)
  }
  // Codex's managed launch can override the copy's configured home.
  if (!isLegacyAgentSessionAccountHome(home)) {
    return false
  }
  const path = readEnvironmentVariable(copy.env, home.variable)?.trim()
  return (
    !!path &&
    normalizeRuntimePathForComparison(path) === normalizeRuntimePathForComparison(home.path)
  )
}
