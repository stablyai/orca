import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  ensureBrowserClientHostOnRuntimeContact,
  installBrowserClientHostReclaim,
  reclaimBrowserClientHostForAdoptedPage
} from './restored-client-hosted-browser-host-attach'

vi.mock('./browser-client-host-identity', () => ({ readBrowserClientHostId: () => 'desktop-own' }))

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
const stubApi = (re: Record<string, unknown>) =>
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { onBrowserClientHostLost: () => () => {}, ...re } }
  })

describe('restored client-hosted browser host attach', () => {
  let stop: (() => void) | null = null
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => void (stop?.(), (stop = null), vi.useRealTimers(), vi.unstubAllGlobals()))

  it('reclaims on first contact, retries viewer errors, and awaits in-flight own-page preparations', async () => {
    const prepare = vi.fn().mockResolvedValue({ kind: 'client' })
    const viewer = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('ipc_transient'))
    stubApi({ browserClientHostViewer: viewer, prepareBrowserClientHostPlacement: prepare })
    const store = createTestStore()
    store.setState({ remoteBrowserPageHandlesByPageId: { 'page-1': ownHandle } })
    const status = {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 0,
      graphStatus: 'ready' as const,
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    }
    stop = installBrowserClientHostReclaim({
      readState: () => store.getState(),
      isInContact: (id) => Boolean(store.getState().runtimeStatusByEnvironmentId.get(id)?.status)
    })
    store.getState().setRuntimeEnvironmentStatus(ENV, { status, checkedAt: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(viewer).toHaveBeenCalledWith(ENV)
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining(REQ))
    await vi.advanceTimersByTimeAsync(31_000)
    prepare.mockClear()
    reclaimBrowserClientHostForAdoptedPage(ENV)
    await vi.advanceTimersByTimeAsync(0)
    expect(prepare).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining(REQ))

    stop()
    const first = Promise.withResolvers<{ kind: 'client' | 'server' }>()
    const p2 = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('probe_miss'))
      .mockResolvedValueOnce({ kind: 'client' })
    stubApi({ prepareBrowserClientHostPlacement: p2 })
    const state = { remoteBrowserPageHandlesByPageId: { 'page-1': ownHandle } }
    stop = installBrowserClientHostReclaim({ readState: () => state, isInContact: () => true })
    const c1 = ensureBrowserClientHostOnRuntimeContact(state, ENV)
    let c2Done = false
    const c2 = ensureBrowserClientHostOnRuntimeContact(state, ENV).then(() => void (c2Done = true))
    await Promise.resolve()
    expect(c2Done).toBe(false)
    first.resolve({ kind: 'client' })
    await Promise.all([c1, c2])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(c2Done).toBe(true)
    expect(p2).toHaveBeenCalledTimes(3)
    expect(p2).toHaveBeenNthCalledWith(1, expect.objectContaining(REQ))
    expect(p2).toHaveBeenNthCalledWith(2, expect.objectContaining(REQ))
  })
})
