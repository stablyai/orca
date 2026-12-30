import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  ensureBrowserClientHostOnRuntimeContact,
  installBrowserClientHostReclaim,
  reclaimBrowserClientHostForAdoptedPage
} from './restored-client-hosted-browser-host-attach'

const mocks: { ownHostId: string | null } = vi.hoisted(() => ({ ownHostId: 'desktop-own' }))
vi.mock('./browser-client-host-identity', () => ({
  readBrowserClientHostId: () => mocks.ownHostId
}))

const ENV = 'env-1'
const REQ = { selector: ENV, preference: 'client', requireStatus: true }
const ownHandle = {
  environmentId: ENV,
  remotePageId: 'page-1',
  placedHere: true as const,
  placement: {
    kind: 'client' as const,
    browserHostClientId: 'desktop-own',
    browserHostGeneration: 1,
    pageHostGeneration: 1
  }
}
const stubEnvApi = (runtimeEnvironments: Record<string, unknown>) =>
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: { onBrowserClientHostLost: () => () => {}, ...runtimeEnvironments }
    }
  })

describe('restored client-hosted browser host attach', () => {
  let stopReclaim: (() => void) | null = null
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.ownHostId = 'desktop-own'
  })
  afterEach(() => {
    stopReclaim?.()
    stopReclaim = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reclaims on first reachable status and retries via backoff when viewer read rejects', async () => {
    const prepare = vi.fn().mockResolvedValue({ kind: 'client' })
    const viewer = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('ipc_transient'))
    stubEnvApi({ browserClientHostViewer: viewer, prepareBrowserClientHostPlacement: prepare })
    const store = createTestStore()
    store.setState({ remoteBrowserPageHandlesByPageId: { 'page-1': ownHandle } })
    stopReclaim = installBrowserClientHostReclaim({
      readState: () => store.getState(),
      isInContact: (id) => Boolean(store.getState().runtimeStatusByEnvironmentId.get(id)?.status)
    })
    store.getState().setRuntimeEnvironmentStatus(ENV, {
      status: {
        runtimeId: 'rt-1',
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      },
      checkedAt: 1
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(viewer).toHaveBeenCalledWith(ENV)
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining(REQ))

    // Wait past the 30s stable window, then reject viewer read -> retries after 2s backoff.
    await vi.advanceTimersByTimeAsync(31_000)
    prepare.mockClear()
    reclaimBrowserClientHostForAdoptedPage(ENV)
    await vi.advanceTimersByTimeAsync(0)
    expect(prepare).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining(REQ))
  })

  it('routes own-page contact reclaim through requireStatus + backoff and awaits in-flight preparation', async () => {
    const first = Promise.withResolvers<{ kind: 'client' | 'server' }>()
    const prepare = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('probe_miss'))
      .mockResolvedValueOnce({ kind: 'client' })
    stubEnvApi({ prepareBrowserClientHostPlacement: prepare })
    const state = { remoteBrowserPageHandlesByPageId: { 'page-1': ownHandle } }
    stopReclaim = installBrowserClientHostReclaim({
      readState: () => state,
      isInContact: () => true
    })
    const call1 = ensureBrowserClientHostOnRuntimeContact(state, ENV)
    let call2Resolved = false
    const call2 = ensureBrowserClientHostOnRuntimeContact(state, ENV).then(() => {
      call2Resolved = true
    })
    await Promise.resolve()
    expect(call2Resolved).toBe(false)
    first.resolve({ kind: 'client' })
    await Promise.all([call1, call2])
    expect(call2Resolved).toBe(true)
    expect(prepare).toHaveBeenNthCalledWith(1, expect.objectContaining(REQ))
    expect(prepare).toHaveBeenNthCalledWith(2, expect.objectContaining(REQ))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(prepare).toHaveBeenCalledTimes(3)
  })
})
