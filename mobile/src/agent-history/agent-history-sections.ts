import {
  filterAiVaultSessions,
  groupAiVaultSessions
} from '../../../src/shared/ai-vault/session-display/ai-vault-session-filters'
import type { AiVaultWorkspaceScopeOwner } from '../../../src/shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import type {
  AiVaultAgent,
  AiVaultScope,
  AiVaultSession,
  AiVaultSessionKind,
  AiVaultSort
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'

export type MobileAgentHistorySection = {
  key: string
  label: string
  data: AiVaultSession[]
}

// Host scopePaths only widen discovery, so narrow Workspace/Project by cwd prefix client-side (desktop's scope paths); All stays unfiltered.
export function buildMobileAgentHistorySections(
  sessions: readonly AiVaultSession[],
  options: {
    query: string
    agents: readonly AiVaultAgent[]
    sessionKind: AiVaultSessionKind
    sort: AiVaultSort
    scope: AiVaultScope
    scopeFilterPaths: readonly string[]
    activeWorktreeOwner?: AiVaultWorkspaceScopeOwner | null
  }
): MobileAgentHistorySection[] {
  // Until worktree.ps supplies prefixes, leave scoped tabs unfiltered rather than flash empty; memo reruns when paths arrive.
  const narrowByPath = options.scope !== 'all' && options.scopeFilterPaths.length > 0
  const filtered = filterAiVaultSessions(sessions, {
    query: options.query,
    agents: options.agents,
    scope: narrowByPath ? 'workspace' : 'all',
    sessionKind: options.sessionKind,
    sort: options.sort,
    activeWorktreePaths: narrowByPath ? options.scopeFilterPaths : [],
    activeWorktreeOwner: options.scope === 'workspace' ? options.activeWorktreeOwner : null,
    hideEmptySessions: true
  })

  const groups = groupAiVaultSessions(filtered, 'folder')
  return groups.map((group) => ({
    key: group.key,
    label: group.label,
    data: group.sessions
  }))
}
