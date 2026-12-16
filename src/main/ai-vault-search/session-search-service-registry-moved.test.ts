import { afterEach, expect, it } from 'vitest'
import type { SessionSearchHostScope } from './session-search-service'
import { searchSessionService, setSessionSearchService } from './session-search-service-registry'
import { AI_VAULT_SEARCH_NAMED_SESSIONS_MAX } from '../../shared/ai-vault/search/ai-vault-search-title-match'

afterEach(() => setSessionSearchService(null))

it('tells the index about moved chats when the caller scopes by path', async () => {
  const scopes: (SessionSearchHostScope | undefined)[] = []
  setSessionSearchService({
    search: async (_request, scope) => {
      scopes.push(scope)
      return { kind: 'unavailable', reason: 'not-ready' }
    },
    status: async () => {
      throw new Error('unused')
    },
    reconcile: async () => undefined
  })
  const moved = { agent: 'claude' as const, sessionId: 's-1', cwd: '/code/b' }
  await searchSessionService(
    { query: 'deploy', filters: { scopePaths: ['/code/b'] } },
    'ipc',
    undefined,
    { movedChats: () => [moved] }
  )
  await searchSessionService({ query: 'deploy' }, 'ipc')
  expect(scopes).toEqual([
    { kind: 'unscoped', moved: [{ agent: 'claude', sessionId: 's-1', cwd: '/code/b' }] },
    undefined
  ])
})

it('says a path: search may be missing sessions when moved chats were left out', async () => {
  setSessionSearchService({
    search: async () => ({
      kind: 'results',
      hits: [],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness: false },
      durationMs: 1
    }),
    status: async () => {
      throw new Error('unused')
    },
    reconcile: async () => undefined
  })
  const many = Array.from({ length: AI_VAULT_SEARCH_NAMED_SESSIONS_MAX + 1 }, (_, index) => ({
    agent: 'claude',
    sessionId: `s-${index}`,
    cwd: '/code/b'
  }))
  const truncated = async (query: string) => {
    const response = await searchSessionService({ query }, 'ipc', undefined, {
      movedChats: () => many
    })
    return response.kind === 'results' ? response.truncated.candidates : null
  }
  expect(await truncated('deploy path:/code/b')).toBe(true)
  expect(await truncated('deploy')).toBe(false)
})
