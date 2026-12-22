// Review may start the host's stopped WSL distro only for the tap that opened it, and its Reload or
// Retry. A shell remount, a reconnect or a settings change runs its build from an effect, so it must not (E9).
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { noteUserOpen } from '../../../query/user-open-intent'
import { commitReviewOpenKey } from './mobile-diff-review-commit-loader'
import { useMobileDiffReviewSnapshot } from './use-mobile-diff-review-snapshot'

const settings = vi.hoisted(() => ({ compareAgainstUpstream: false }))
vi.mock('../../../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => 'local'
}))
vi.mock('../../settings/mobile-source-control-settings', () => ({
  useMobileSourceControlSettings: () => ({ settings: { ...settings } })
}))
vi.mock('../../../query/host-query', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Only the build's own reads run: the screen's observer would join or replace them.
  useHostQuery: () => ({ data: undefined, dataUpdatedAt: 0 })
}))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  settings.compareAgainstUpstream = false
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

it('wakes for the opening tap and Reload, not a remount, reconnect or settings change', async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient()
  const worktreeId = 'repo-1::/src/app'
  const sha = 'b'.repeat(40)
  let reload: () => Promise<void> = async () => {}
  function Review({ connected }: { connected: boolean }) {
    reload = useMobileDiffReviewSnapshot({
      client,
      connState: connected ? 'connected' : 'disconnected',
      hostId: 'host-1',
      worktreeId,
      commitOid: sha,
      filter: 'commit',
      setActionError: () => {}
    }).loadReviewData
    return null
  }
  const review = (connected = true) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Review, { connected })
    )
  const wakes = () =>
    client.requests
      .filter((request) => request.method === 'git.commitCompare')
      .map((request) => {
        const params = request.args[1]
        return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
      })

  noteUserOpen(commitReviewOpenKey(worktreeId, sha))
  await act(async () => {
    renderer = create(review())
  })
  settings.compareAgainstUpstream = true
  await act(async () => renderer!.update(review()))
  await act(async () => renderer!.unmount())
  await act(async () => {
    renderer = create(review())
  })
  await act(async () => renderer!.update(review(false)))
  await act(async () => renderer!.update(review()))
  await act(async () => void reload())

  expect(wakes()).toEqual([true, false, false, false, true])
})

it("a commit review's Retry cut short by a disconnect leaves the reconnect read passive", async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient()
  const sha = 'c'.repeat(40)
  let reload: () => Promise<void> = async () => {}
  function Review({ connected }: { connected: boolean }) {
    reload = useMobileDiffReviewSnapshot({
      client,
      connState: connected ? 'connected' : 'disconnected',
      hostId: 'host-1',
      worktreeId: 'repo-1::/src/app',
      commitOid: sha,
      filter: 'commit',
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
  const wakes = () =>
    client.requests
      .filter((request) => request.method === 'git.commitCompare')
      .map((request) => {
        const params = request.args[1]
        return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
      })

  await act(async () => {
    renderer = create(review(true))
  })
  await act(async () => {
    void reload()
    renderer!.update(review(false))
  })
  await act(async () => renderer!.update(review(true)))

  await vi.waitFor(() => expect(wakes()).toEqual([false, false]))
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
