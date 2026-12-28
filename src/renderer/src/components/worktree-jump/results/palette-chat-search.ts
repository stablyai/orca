import type {
  AiVaultAgent,
  AiVaultSearchSort,
  AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultTitleFit,
  aiVaultTitleQuery
} from '#shared/ai-vault/search/ai-vault-search-title-match'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { aiVaultSearchHitToSession } from '@/components/right-sidebar/ai-vault/search/ai-vault-search-session'

export type ChatMatch = { session: AiVaultSession; snippet?: string }
type SearchScope = {
  hostId: ExecutionHostId
  agents: AiVaultAgent[]
  searchSort: AiVaultSearchSort
  indexed: boolean
  pairing?: number
  runtimeId?: string | null
}
type Page = { projectKey?: string; cursor?: string }

export const MAX_CHAT_PROJECTS = 256
const CONCURRENCY = 4
const MAX_PAGES_PER_PROJECT = 3
const EXTRA_PAGES = 8

export async function searchChats(
  query: string,
  { hostId, agents, searchSort, indexed, pairing, runtimeId }: SearchScope,
  projectKeys: readonly string[],
  cancelled: () => boolean,
  enough: (matches: readonly ChatMatch[]) => boolean
): Promise<ChatMatch[] | null> {
  if (!indexed || projectKeys.length > MAX_CHAT_PROJECTS) {
    return []
  }
  if (hostId !== 'local' && pairing === undefined) {
    return []
  }
  const target =
    pairing === undefined
      ? undefined
      : { pairingRevision: pairing, runtimeId: runtimeId ?? undefined }
  // A single project per request also works with runtimes that strip unknown scope fields.
  let pages: Page[] = projectKeys.length ? projectKeys.map((projectKey) => ({ projectKey })) : [{}]
  const filters = { agents, ...(searchSort === 'relevance' ? {} : { sort: searchSort }) }
  const title =
    projectKeys.length > 1 && searchSort === 'relevance' ? aiVaultTitleQuery(query) : null
  const matches: (ChatMatch & { score: number; fit: number })[] = []
  let remaining = EXTRA_PAGES
  let stopped = false
  for (let round = 0; round < MAX_PAGES_PER_PROJECT && pages.length; round++) {
    const results = await mapWithConcurrency(pages, CONCURRENCY, async ({ projectKey, cursor }) => {
      if (cancelled() || stopped) {
        return
      }
      const response = await window.api.aiVault
        .searchSessions(
          {
            query,
            freshness: 'indexed',
            filters,
            ...(projectKey ? { within: { kind: 'project', projectKey } } : {}),
            ...(cursor ? { cursor } : {})
          },
          hostId,
          target
        )
        .catch(() => null)
      if (response?.kind === 'unavailable' && response.reason !== 'scope-unknown') {
        stopped = true
      }
      return response
    })
    if (cancelled()) {
      return null
    }
    const next: Page[] = []
    for (const [index, response] of results.entries()) {
      // A temporary outage on a later page doesn't invalidate earlier hits.
      if (
        response?.kind === 'unavailable' &&
        (response.reason === 'disabled' || response.reason === 'unsupported-agent')
      ) {
        return []
      }
      if (response?.kind !== 'results') {
        continue
      }
      for (const hit of response.hits) {
        if (!hit.structuredSession || (hit.executionHostId && hit.executionHostId !== hostId)) {
          continue
        }
        const session = aiVaultSearchHitToSession(hit, hostId)
        // Index hits and list rows must agree when a deletion arrives during search.
        session.hostPairingRevision = pairing
        matches.push({
          session,
          snippet: hit.evidence?.snippet,
          score: hit.score,
          fit: title ? aiVaultTitleFit(hit.title, title) : 0
        })
      }
      const { projectKey, cursor } = pages[index]
      const more = response.page?.hasMore && response.page.cursor
      if (more && more !== cursor && remaining > 0) {
        next.push({ projectKey, cursor: more })
        remaining--
      }
    }
    if (stopped || !next.length || enough(matches)) {
      break
    }
    pages = next
  }
  // Only merge independent rankings. A single scope already has the host's exact ordering.
  if (projectKeys.length > 1) {
    matches.sort(
      (a, b) =>
        b.fit - a.fit ||
        (title && !a.fit ? b.score - a.score : 0) ||
        (b.session.updatedAt ?? '').localeCompare(a.session.updatedAt ?? '')
    )
  }
  return matches
}
