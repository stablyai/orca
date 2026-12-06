import {
  filterAiVaultSessions,
  groupAiVaultSessions
} from '../../../src/shared/ai-vault/session-display/ai-vault-session-filters'
import type {
  AiVaultAgent,
  AiVaultSession,
  AiVaultSort
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import { aiVaultBookmarkKey } from '../../../src/shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { MobileAgentHistoryScope } from './agent-history-scope-paths'

import type { Translate } from '../i18n/mobile-i18n'
import {
  buildMobileAgentHistoryCard,
  type MobileAgentHistoryCard
} from './agent-history-session-card'

// SectionList requires data field; naming it cards renders no rows.
export type MobileAgentHistorySection = {
  key: string
  label: string
  data: MobileAgentHistoryCard[]
}

// Host scopePaths only widen discovery, so narrow Workspace/Project by cwd prefix client-side (desktop's scope paths);
// All stays unfiltered, and Bookmarks keeps only the bookmarked sessions from wherever they ran.
export function buildMobileAgentHistorySections(
  sessions: readonly AiVaultSession[],
  options: {
    query: string
    agents: readonly AiVaultAgent[]
    sort: AiVaultSort
    scope: MobileAgentHistoryScope
    scopeFilterPaths: readonly string[]
    activeWorktreePath: string | null
    bookmarkKeys: ReadonlySet<string>
    now: number
  },
  t: Translate
): MobileAgentHistorySection[] {
  // Until worktree.ps supplies prefixes, leave scoped tabs unfiltered rather than flash empty; memo reruns when paths arrive.
  const narrowByPath =
    (options.scope === 'workspace' || options.scope === 'project') &&
    options.scopeFilterPaths.length > 0
  const filtered = filterAiVaultSessions(
    options.scope === 'bookmarks'
      ? sessions.filter((session) => options.bookmarkKeys.has(aiVaultBookmarkKey(session)))
      : sessions,
    {
      query: options.query,
      agents: options.agents,
      scope: narrowByPath ? 'workspace' : 'all',
      sort: options.sort,
      activeWorktreePaths: narrowByPath ? options.scopeFilterPaths : [],
      hideEmptySessions: true
    }
  )

  const groups = groupAiVaultSessions(filtered, 'folder')
  return groups.map((group) => ({
    key: group.key,
    label: group.label,
    data: group.sessions.map((session) =>
      buildMobileAgentHistoryCard(session, options.activeWorktreePath, options.now, t)
    )
  }))
}
