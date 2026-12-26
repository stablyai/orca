import type {
  AiVaultSession,
  AiVaultSort
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchHit } from '../../../src/shared/ai-vault/search/ai-vault-search-types'
import { normalizeExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import {
  groupAiVaultSessions,
  sessionSortTime
} from '../../../src/shared/ai-vault/session-display/ai-vault-session-filters'
import type { MobileAgentHistoryRow, MobileAgentHistorySection } from './agent-history-sections'

export function buildMobileAgentHistorySearchSections(
  hits: readonly AiVaultSearchHit[],
  sessions: readonly AiVaultSession[],
  sort: AiVaultSort
): MobileAgentHistorySection[] {
  const history = new Map<string, AiVaultSession | null>()
  const keyOf = (session: Pick<AiVaultSession, 'agent' | 'sessionId'>, hostId: string) =>
    JSON.stringify([hostId, session.agent, session.sessionId])
  for (const row of sessions) {
    const key = keyOf(row, row.executionHostId)
    history.set(key, history.has(key) ? null : row)
  }
  const matches = new Map<string, MobileAgentHistoryRow>()
  for (const hit of hits) {
    const executionHostId = normalizeExecutionHostId(hit.executionHostId) ?? 'local'
    const key = keyOf(hit, executionHostId)
    if (matches.has(key)) {
      continue
    }
    // Legacy hit paths and commands stay redacted. Only borrow one unambiguous history row.
    const listed = history.get(key)
    const session =
      listed &&
      (!hit.structuredSession ||
        hit.structuredSession.sessionId === listed.structuredSession?.sessionId)
        ? listed
        : {
            id: `search:${key}`,
            executionHostId,
            agent: hit.agent,
            sessionId: hit.sessionId,
            title: hit.title,
            cwd: hit.cwd,
            branch: hit.branch,
            model: null,
            filePath: '',
            codexHome: null,
            createdAt: null,
            updatedAt: hit.updatedAt,
            modifiedAt: hit.updatedAt ?? '',
            messageCount: hit.messageCount,
            totalTokens: 0,
            previewMessages: [],
            queuedMessageCount: 0,
            subagentTranscriptCount: 0,
            resumeCommand: '',
            subagent: null,
            ...(hit.structuredSession ? { structuredSession: hit.structuredSession } : {})
          }
    const resumable =
      session.structuredSession !== undefined ||
      (hit.source.presence === 'present' && session.filePath !== '')
    matches.set(key, {
      ...session,
      matchSnippet: hit.evidence?.snippet.replace(/\[\[([\s\S]*?)\]\]/g, '$1'),
      searchResultReadOnly: !resumable
    })
  }
  const rows = [...matches.values()]
  rows.sort((a, b) => sessionSortTime(b, sort) - sessionSortTime(a, sort))
  return groupAiVaultSessions(rows, 'folder').map(({ key, label, sessions: data }) => ({
    key,
    label,
    data
  }))
}
