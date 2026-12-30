import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  agentSessionAccountHome,
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acquiredAgentSessionAccount } from '../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import { resolveOrcaManagedCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'

export function projectedAccountHome(ownership: StructuredProviderSessionOwnership) {
  if (ownership.role === 'past') {
    return undefined
  }
  const home = acquiredAccountHome(ownership.sessionId) ?? ownership.key.home
  if (!home) {
    return undefined
  }
  if (!isLegacyAgentSessionAccountHome(home)) {
    return home
  }
  if (
    ownership.provider === 'codex' &&
    !ownership.wslDistro &&
    normalizeRuntimePathForComparison(home.path) ===
      normalizeRuntimePathForComparison(resolveOrcaManagedCodexHomePath())
  ) {
    return undefined
  }
  const directory =
    ownership.provider === 'claude' && home.variable === 'CLAUDE_CONFIG_DIR'
      ? '.claude'
      : ownership.provider === 'codex' && home.variable === 'CODEX_HOME'
        ? '.codex'
        : null
  // Only a known native default proves identity; custom and legacy shared homes do not.
  return !ownership.wslDistro &&
    directory &&
    normalizeRuntimePathForComparison(home.path) ===
      normalizeRuntimePathForComparison(join(homedir(), directory))
    ? null
    : home
}

/** The account the host last launched this chat under, when it observed one; the founding home otherwise. */
function acquiredAccountHome(sessionId: string): AgentSessionAccountHome | undefined {
  const store = getStructuredAgentSessionHost()?.deps.store
  const record = store?.getRecord(sessionId)
  const acquired = store && record ? acquiredAgentSessionAccount(record, store.hostId) : null
  return acquired
    ? agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, acquired.recipe.home)
    : undefined
}
