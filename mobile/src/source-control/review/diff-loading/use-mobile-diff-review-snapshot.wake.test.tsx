// Review's build reads status when it holds no copy. An effect runs that build (a shell remount, the
// compare setting arriving, a reconnect), so only a noted open may let it start a stopped WSL distro (E9).
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileDiffReviewSnapshot } from './use-mobile-diff-review-snapshot'

const settings = vi.hoisted(() => ({ compareAgainstUpstream: false }))
vi.mock('../../../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => 'local'
}))
vi.mock('../../settings/mobile-source-control-settings', () => ({
  useMobileSourceControlSettings: () => ({ settings: { ...settings } })
}))
// Only the build's own status read runs: the screen's observer would join or replace it.
vi.mock('../../../query/host-query', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostQuery: () => ({ data: undefined, dataUpdatedAt: 0 })
}))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

function retryHarness() {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient()
  let retry: () => Promise<void> = async () => {}
  function Review({ connected }: { connected: boolean }) {
    retry = useMobileDiffReviewSnapshot({
      client,
      connState: connected ? 'connected' : 'disconnected',
      hostId: 'host-1',
      worktreeId: 'repo-1::/src/app',
      commitOid: null,
      filter: 'all',
      setActionError: () => {}
    }).loadReviewData
    return null
  }
  const review = (connected: boolean) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Review, { connected })
    )
  const statusReads = () => client.requests.filter((request) => request.method === 'git.status')
  const wakes = () =>
    statusReads().map((request) => {
      const params = request.args[1]
      return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
    })
  const refuseReads = () => {
    for (const request of statusReads()) {
      request.reject(new Error('stopped'))
    }
  }
  return { review, retry: () => retry(), statusReads, wakes, refuseReads }
}

it("Retry after a remount's refused read wakes, and a reconnect after it does not", async () => {
  const { review, retry, statusReads, wakes, refuseReads } = retryHarness()
  await act(async () => {
    renderer = create(review(true))
  })
  await vi.waitFor(() => expect(statusReads().length).toBeGreaterThan(0))
  await act(async () => refuseReads())
  await act(async () => void retry())
  await vi.waitFor(() => expect(wakes()).toEqual([false, true]))
  await act(async () => refuseReads())
  await act(async () => renderer!.update(review(false)))
  await act(async () => renderer!.update(review(true)))

  await vi.waitFor(() => expect(wakes()).toEqual([false, true, false]))
})

it('a Retry cut short by a disconnect leaves the reconnect read passive', async () => {
  const { review, retry, statusReads, wakes, refuseReads } = retryHarness()
  await act(async () => {
    renderer = create(review(true))
  })
  await vi.waitFor(() => expect(statusReads().length).toBeGreaterThan(0))
  await act(async () => refuseReads())
  // The Retry's build runs disconnected and returns before reading status.
  await act(async () => {
    void retry()
    renderer!.update(review(false))
  })
  await act(async () => renderer!.update(review(true)))

  await vi.waitFor(() => expect(wakes()).toEqual([false, false]))
})

it('a Retry while waiting for the host leaves the reconnect read passive', async () => {
  const { review, retry, statusReads, wakes } = retryHarness()
  await act(async () => {
    renderer = create(review(false))
  })
  await act(async () => void retry())
  await act(async () => renderer!.update(review(true)))

  await vi.waitFor(() => expect(statusReads().length).toBeGreaterThan(0))
  expect(wakes()).toEqual([false])
})

it('a shell remount, the compare setting arriving and a reconnect all read status passively', async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient()
  function Review({ connected }: { connected: boolean }) {
    useMobileDiffReviewSnapshot({
      client,
      connState: connected ? 'connected' : 'disconnected',
      hostId: 'host-1',
      worktreeId: 'repo-1::/src/app',
      commitOid: null,
      filter: 'all',
      setActionError: () => {}
    })
    return null
  }
  const review = (connected = true) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Review, { connected })
    )
  const statusReads = () => client.requests.filter((request) => request.method === 'git.status')
  // Each read fails, so the next build has no copy and no read in flight to join.
  const failReads = async () => {
    await vi.waitFor(() => expect(statusReads().length).toBeGreaterThan(0))
    for (const request of statusReads()) {
      request.reject(new Error('stopped'))
    }
  }

  await act(async () => {
    renderer = create(review())
  })
  await act(failReads)
  settings.compareAgainstUpstream = true
  await act(async () => renderer!.update(review()))
  await act(failReads)
  await act(async () => renderer!.update(review(false)))
  await act(async () => renderer!.update(review()))
  await act(failReads)

  const wakes = statusReads().map((request) => {
    const params = request.args[1]
    return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
  })
  expect(wakes).toEqual([false, false, false])
})
