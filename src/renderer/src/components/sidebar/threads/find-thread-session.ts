import {
  aiVaultHistoryAgents,
  isAiVaultSessionResumableContent,
  type AiVaultAgent,
  type AiVaultSession
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { DEFAULT_AI_VAULT_SCAN_LIMIT } from '../../../../../shared/ai-vault/scanning/ai-vault-session-depth'
import { AI_VAULT_TITLE_FIT } from '../../../../../shared/ai-vault/search/ai-vault-search-title-match'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  aiVaultSearchHitToSession,
  canResumeAiVaultSearchHit
} from '../../right-sidebar/ai-vault/search/ai-vault-search-session'
import type { SavedThread } from './thread-record'

export async function findThreadSession(
  row: SavedThread,
  agent: AiVaultAgent,
  provider: string,
  workspacePath: string,
  indexed: boolean,
  signal: AbortSignal,
  superseded: () => boolean,
  searchAll: () => Promise<boolean>
) {
  const { host, workspace } = row
  const agents = aiVaultHistoryAgents(agent)
  const matches = (s: AiVaultSession) =>
    s.executionHostId === host &&
    !s.subagent &&
    (!s.structuredSession || s.structuredSession.workspaceId === workspace) &&
    agents.includes(s.agent) &&
    s.sessionId === provider
  const cancelled = () => signal.aborted || superseded()
  if (cancelled()) {
    return null
  }
  if (indexed && provider.length <= 512) {
    const result = await window.api.aiVault
      .searchSessions(
        {
          query: provider,
          namedSessions: agents.map((agent) => ({
            agent,
            sessionId: provider,
            fit: AI_VAULT_TITLE_FIT.whole
          })),
          titles: false,
          filters: { agents },
          freshness: 'indexed',
          limit: 8
        },
        host
      )
      .catch(() => null)
    if (cancelled()) {
      return null
    }
    if (result?.kind === 'results') {
      const hits = result.hits.filter(
        (hit) =>
          (!hit.executionHostId || hit.executionHostId === host) &&
          hit.sessionId === provider &&
          agents.includes(hit.agent)
      )
      if (
        hits.length === 1 &&
        canResumeAiVaultSearchHit(hits[0]) &&
        (hits[0].structuredSession || hits[0].source.filePath)
      ) {
        const session = aiVaultSearchHitToSession(hits[0], host)
        if (matches(session) && isAiVaultSessionResumableContent(session)) {
          return session
        }
      }
    }
  }
  const scopePaths = [...new Set([row.cwd, workspacePath].filter((path): path is string => !!path))]
  // A small recent scan usually suffices. Recover older sessions in their original working directory.
  for (const depth of ['recent', 'workspace', 'all'] as const) {
    if (depth === 'all' && (!(await searchAll()) || cancelled())) {
      return null
    }
    const requestToken = createNonSecureContextUuid()
    const cancelScan = () => {
      void window.api.aiVault.cancelListSessions({ requestToken }).catch(() => {})
    }
    signal.addEventListener('abort', cancelScan, { once: true })
    try {
      const result = await window.api.aiVault.listSessions({
        executionHostScope: host,
        ...(depth === 'all'
          ? { unlimited: true }
          : { limit: depth === 'recent' ? 64 : DEFAULT_AI_VAULT_SCAN_LIMIT }),
        ...(depth === 'workspace' && scopePaths.length ? { scopePaths } : {}),
        includeArchived: true,
        wake: true,
        requestToken
      })
      if (cancelled() || result.cancelled) {
        return null
      }
      const found = result.sessions.filter(matches)
      if (found.length > 0) {
        return found.length === 1 ? found[0] : undefined
      }
    } finally {
      signal.removeEventListener('abort', cancelScan)
    }
  }
  return undefined
}
