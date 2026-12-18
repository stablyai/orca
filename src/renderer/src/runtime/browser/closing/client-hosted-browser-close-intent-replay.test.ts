import { afterEach, expect, it, vi } from 'vitest'
import { CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS } from '../../../../../shared/workspace-session/client-hosted-browser-close-intent'
import type { ClientHostedBrowserCloseIntentReplayStore } from './client-hosted-browser-close-intent-replay'

const NOW = 40 * CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS

const { callRuntimeRpc } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(
    async (_target: unknown, _method: unknown, _params: { page: string }) => ({})
  )
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const { replayClientHostedBrowserCloseIntents } =
  await import('./client-hosted-browser-close-intent-replay')

function storeWith(
  intents: { browserPageId: string; worktreeId: string; closedAt: number }[]
): ClientHostedBrowserCloseIntentReplayStore & { cleared: string[][] } {
  const cleared: string[][] = []
  return {
    cleared,
    clientHostedBrowserCloseIntentsByEnvironment: { 'env-1': intents },
    clearClientHostedBrowserCloseIntents: (_environmentId, browserPageIds) => {
      cleared.push([...browserPageIds])
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  callRuntimeRpc.mockClear()
})

it('drops expired intents without sending them, and still sends fresh ones', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const store = storeWith([
    {
      browserPageId: 'page-expired',
      worktreeId: 'wt-1',
      closedAt: NOW - CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS - 1
    },
    {
      browserPageId: 'page-boundary',
      worktreeId: 'wt-1',
      closedAt: NOW - CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS
    },
    { browserPageId: 'page-fresh', worktreeId: 'wt-1', closedAt: NOW }
  ])
  await replayClientHostedBrowserCloseIntents('env-1', store)
  const sentPages = callRuntimeRpc.mock.calls.map((call) => call[2].page)
  expect(sentPages).toEqual(['page-boundary', 'page-fresh'])
  expect(store.cleared).toEqual([['page-expired', 'page-boundary', 'page-fresh']])
})
