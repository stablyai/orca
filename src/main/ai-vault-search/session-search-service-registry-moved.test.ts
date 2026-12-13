import { afterEach, expect, it } from 'vitest'
import type { SessionSearchHostScope } from './session-search-service'
import { searchSessionService, setSessionSearchService } from './session-search-service-registry'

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
