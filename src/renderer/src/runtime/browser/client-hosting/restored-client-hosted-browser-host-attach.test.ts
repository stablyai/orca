import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  ensureBrowserClientHostOnRuntimeContact as onContact,
  installBrowserClientHostReclaim as installReclaim,
  reclaimBrowserClientHostForAdoptedPage as reclaimAdopted
} from './restored-client-hosted-browser-host-attach'

vi.mock('./browser-client-host-identity', () => ({ readBrowserClientHostId: () => 'desktop-own' }))

const ENV = 'env-1'
const hasReq = expect.objectContaining({ selector: ENV, preference: 'client', requireStatus: true })
const PL = { kind: 'client' as const, browserHostClientId: 'desktop-own', browserHostGeneration: 1 }
const H0 = { environmentId: ENV, remotePageId: 'page-1', placedHere: true as const }
const ownHandle = { ...H0, placement: { ...PL, pageHostGeneration: 1 } }
const stub = (re: Record<string, unknown>) =>
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { onBrowserClientHostLost: () => () => {}, ...re } }
  })
const ST0 = { rendererGraphEpoch: 0, graphStatus: 'ready' as const, authoritativeWindowId: null }
const entry = (runtimeId: string, g: number) => ({
  status: { ...ST0, runtimeId, liveTabCount: 0, liveLeafCount: 0 },
  checkedAt: g,
  connectionGeneration: g,
  hostContactEpoch: 1
})

describe('restored client-hosted browser host attach', () => {
  let stop: (() => void) | null = null
  const adv = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => void (stop?.(), (stop = null), vi.useRealTimers(), vi.unstubAllGlobals()))

  it('reclaims on first contact, shares same-gen calls, and retries restarts/failures', async () => {
    const prepare = vi.fn().mockResolvedValue({ kind: 'client' })
    const viewer = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('ipc'))
    stub({ browserClientHostViewer: viewer, prepareBrowserClientHostPlacement: prepare })
    const store = createTestStore()
    const g = () => store.getState()
    const isInContact = (id: string) => Boolean(g().runtimeStatusByEnvironmentId.get(id)?.status)
    store.setState({ remoteBrowserPageHandlesByPageId: { 'page-1': ownHandle } })
    stop = installReclaim({ readState: g, isInContact })
    g().setRuntimeEnvironmentStatus(ENV, entry('rt-1', 1))
    await adv(0)
    expect([viewer.mock.calls, prepare.mock.calls[0]?.[0]]).toEqual([[[ENV]], hasReq])
    await adv(31_000)
    void (prepare.mockClear(), reclaimAdopted(ENV))
    await adv(0)
    expect(prepare).not.toHaveBeenCalled()
    await adv(2_000)
    expect(prepare).toHaveBeenCalledWith(hasReq)
    stop()
    type Res = { kind: 'client' | 'server' }
    const [d1, d2, d3, d4] = [0, 1, 2, 3].map(() => Promise.withResolvers<Res>())
    const ok = () => Promise.resolve({ kind: 'client' as const })
    const miss = () => Promise.reject(new Error('probe_miss'))
    const q = [() => d1.promise, miss, ok, () => d2.promise, () => d3.promise, ok, miss, ok]
    q.push(() => d4.promise, ok)
    const p2 = vi.fn((_arg: unknown) => q.shift()!())
    const noStatus = { remoteBrowserPageHandlesByPageId: { 'page-1': ownHandle } }
    stub({ prepareBrowserClientHostPlacement: p2 })
    stop = installReclaim({ readState: () => noStatus, isInContact: () => true })
    const c1 = onContact(noStatus, ENV)
    let c2Done = false
    const c2 = onContact(noStatus, ENV).then(() => (c2Done = true))
    await Promise.resolve()
    expect(c2Done).toBe(false)
    await (d1.resolve({ kind: 'client' }), Promise.all([c1, c2]))
    await adv(2_000)
    const calls = p2.mock.calls
    expect([c2Done, calls.length, calls[0]?.[0], calls[1]?.[0]]).toEqual([true, 3, hasReq, hasReq])
    let slots = 0
    const get = (o: Record<string, typeof ownHandle>, k: string) => (slots++, o[k])
    const statuses = new Map([[ENV, entry('rt-1', 1)]])
    const rest = { environmentId: ENV, remotePageId: 'page-1', restoredClientHosted: true as const }
    type Handle = typeof ownHandle | typeof rest
    const mk = (h: Record<string, Handle>) => ({
      remoteBrowserPageHandlesByPageId: h,
      runtimeStatusByEnvironmentId: statuses
    })
    const s = mk(new Proxy({ 'page-1': ownHandle }, { get }))
    const [a1, before, a2] = [onContact(s, ENV), slots, onContact(s, ENV)]
    await (expect(slots).toBe(before), d2.resolve({ kind: 'client' }), Promise.all([a1, a2]))
    const b1 = (statuses.set(ENV, entry('rt-1', 1)), onContact(s, ENV))
    statuses.set(ENV, entry('rt-2', 2))
    await (d3.resolve({ kind: 'client' }), Promise.all([b1, onContact(s, ENV)]))
    await (Promise.all([onContact(s, ENV), onContact(s, ENV)]), adv(4_000))
    const [u1, u2] = [onContact(mk({ p: rest }), ENV), onContact(mk({ p: ownHandle }), ENV)]
    await (d4.resolve({ kind: 'server' }), Promise.all([u1, u2]))
    const autoReq = expect.objectContaining({ selector: ENV, preference: 'auto' })
    expect([calls[8]?.[0], calls[9]?.[0], calls.length]).toEqual([autoReq, hasReq, 10])
  })
})
