// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { useClientHostedPageAttachment as useAttach } from './use-client-hosted-page-attachment'

type V = 'own-computer' | 'teammate' | null
type Fn = () => void
type Opts = { freedOnly?: boolean }
type Wake = { onMounted: Fn; onUnavailable: Fn; options?: Opts; stopped: boolean }
const m = vi.hoisted(() => ({
  wakes: new Array<Wake>(),
  outcomes: new Array<string>(),
  shown: true,
  attached: false,
  shownCbs: new Set<Fn>(),
  refresh: vi.fn<() => Promise<void>>(async () => {}),
  readViewer: vi.fn<() => Promise<V>>(async () => 'own-computer'),
  viewerCbs: new Set<(e: { environmentId: string; viewer: V }) => void>()
}))
vi.mock('../../host-guest/client-pages/browser-client-page-renderer-installation', () => ({
  hasAttachedBrowserClientPage: () => m.attached,
  wakeBrowserClientPage: (_p: unknown, onMounted: Fn, onUnavailable: Fn, options?: Opts) => {
    const c: Wake = { onMounted, onUnavailable, options, stopped: false }
    return (m.wakes.push(c), () => void (c.stopped = true))
  }
}))
vi.mock('../../host-guest/client-pages/browser-client-page-freed-pages', () => ({
  isBrowserClientPageFreed: () => false,
  isBrowserClientPageDiscardPending: () => false
}))
vi.mock('../../host-guest/client-pages/browser-client-page-paint-retention', () => ({
  isBrowserClientPageContainerShown: () => m.shown,
  whenBrowserClientPageContainerShown: (_el: HTMLElement, cb: Fn) =>
    m.shown ? (cb(), () => {}) : (m.shownCbs.add(cb), () => void m.shownCbs.delete(cb))
}))
vi.mock('@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach', () => ({
  ensureBrowserClientHostOnRuntimeContact: vi.fn(async () => {})
}))
vi.mock('@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: () => m.refresh()
}))
vi.mock('@/diagnostics/telemetry/remote-outcome-telemetry', () => ({
  observeRemoteOutcome: (key: string) => m.outcomes.push(key)
}))

const [ENV, PAGE] = ['env-1', 'page-1']
const UNAVAIL = 'browser_client_page_renderer_visible_page_unavailable'
const GUEST = 'browser_client_page_guest_unavailable'
const FAIL = 'client_hosted_page_recover_wake_failed'
const LIVE = {
  runtimeId: 'rt-1',
  rendererGraphEpoch: 0,
  graphStatus: 'ready' as const,
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}
const P3 = {
  kind: 'client' as const,
  browserHostClientId: 'desktop-own',
  browserHostGeneration: 1,
  pageHostGeneration: 3
}
const CTX = { worktreeId: 'repo::/ws', mayHostHere: true }
const step = (fn: Fn) => act(async () => void (fn(), await new Promise((r) => setTimeout(r, 0))))
const mount = (p = PAGE, runtimeEnvironmentId = ENV) =>
  renderHook(() => useAttach(p, vi.fn(), { current: null }, { ...CTX, runtimeEnvironmentId }))
const setContact = (id: string, up: boolean) =>
  useAppStore.setState((s) => ({
    runtimeStatusByEnvironmentId: new Map(s.runtimeStatusByEnvironmentId).set(id, {
      status: up ? LIVE : null,
      checkedAt: 1
    })
  }))
const show = () => Array.from(m.shownCbs).forEach((cb) => (m.shownCbs.delete(cb), cb()))
const emitV = (environmentId: string, viewer: V) =>
  act(() => Array.from(m.viewerCbs).forEach((cb) => cb({ environmentId, viewer })))
const eq = <T>(a: T, b: T) => expect(a).toEqual(b)
const set = (shown: boolean, attached: boolean) => Object.assign(m, { shown, attached })
const onV = (cb: (e: { environmentId: string; viewer: V }) => void) => (
  m.viewerCbs.add(cb),
  () => void m.viewerCbs.delete(cb)
)
const rtApi = {
  browserClientHostViewer: () => m.readViewer(),
  onBrowserClientHostViewerChanged: onV
}

describe('client-hosted page attachment recovery lifecycle', () => {
  let el: HTMLDivElement
  beforeEach(() => {
    void (set(true, false), m.shownCbs.clear(), m.viewerCbs.clear())
    m.wakes.length = m.outcomes.length = 0
    m.refresh.mockReset().mockResolvedValue(undefined)
    m.readViewer.mockReset().mockResolvedValue('own-computer')
    el = document.body.appendChild(document.createElement('div'))
    const h = { [PAGE]: { environmentId: ENV, remotePageId: PAGE, placement: P3 } }
    useAppStore.setState({
      remoteBrowserPageHandlesByPageId: annotateBrowserPageHandles(h, [PAGE])
    })
    setContact(ENV, true)
    vi.stubGlobal('window', { api: { runtimeEnvironments: rtApi } })
  })
  afterEach(() => void (cleanup(), el.remove(), vi.unstubAllGlobals()))

  it('bounds reopen failures, fences hide/contact/revival/freedOnly, and ignores rejected viewer reads', async () => {
    const { result: r } = mount()
    const intent = (i: 'stop' | 'reload') => act(() => r.current.reloadRecovery.onGuestMissing?.(i))
    const wake = (h = r, g = 3) => act(() => void h.current.wakeWhenShown(el, g, UNAVAIL))
    const lose = () => act(() => r.current.recoverLostGuest(el, 3))
    const [rev, err] = [() => r.current.remountRevision, () => r.current.attachmentError]
    const fail = (i = m.wakes.length - 1) => step(() => m.wakes[i]!.onUnavailable())
    const done = (i = m.wakes.length - 1) => step(() => m.wakes[i]!.onMounted())
    const miss = async (h = r, g = 3) => (wake(h, g), await fail())
    const miss2 = async (h = r, g = 3) => (await miss(h, g), await fail(), m.wakes.at(-1)!)
    const reMiss = async () => (act(() => void (intent('reload'), wake())), await fail())
    const reLose = () => act(() => void (intent('reload'), lose()))
    const showAll = () => step(() => ((m.shown = true), show()))
    const up = (v: boolean) => step(() => setContact(ENV, v))
    const bounceV = () => (emitV(ENV, null), emitV(ENV, 'own-computer'))
    const hideM = (w = m.wakes.at(-1)!) => step(() => (set(false, true), w.onMounted()))
    // 1. Bounded unmarked-loss freedOnly + Stop/Reload + generation-scoped telemetry.
    act(() => void (lose(), m.wakes[0]!.onMounted(), r.current.setAttachmentError(null), lose()))
    eq([m.wakes.map((w) => w.options), err(), m.outcomes], [[{ freedOnly: true }], GUEST, [FAIL]])
    act(() => void (intent('reload'), wake(), intent('stop')))
    eq(m.wakes[1]?.stopped && Boolean(r.current.reloadRecovery.onGuestMissing), true)
    const g0 = Promise.withResolvers<void>()
    m.refresh.mockReturnValueOnce(g0.promise)
    await reMiss()
    eq(rev(), 3)
    await step(() => (intent('stop'), g0.resolve()))
    eq(m.wakes.length, 3)
    m.outcomes.length = 0
    act(() => void (reLose(), intent('stop'), r.current.noteSettledNavigation(4), reLose()))
    act(() => void (m.wakes.at(-1)!.onMounted(), r.current.setAttachmentError(null)))
    act(() => r.current.noteSettledNavigation(4))
    eq(m.outcomes, [])
    // 2. Hide/contact fencing during final wake + settled nav ok + viewer catch-up + 1 shared bridge.
    await reMiss()
    await ((m.shown = false), fail())
    eq([m.wakes[5]?.stopped, err(), m.shownCbs.size], [true, null, 1])
    await showAll()
    await step(() => (setContact(ENV, false), m.wakes.at(-1)!.onMounted()))
    eq([rev(), m.outcomes], [6, []])
    await up(true)
    act(() => void (m.wakes.at(-1)!.onMounted(), r.current.noteSettledNavigation(3)))
    eq([rev(), m.outcomes], [7, ['client_hosted_page_recover_ok']])
    m.readViewer.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    await miss()
    eq(rev(), 8)
    setContact('env-2', true)
    const p2 = mount('page-2', 'env-2')
    await miss2(r, 3)
    await miss2(p2.result, 1)
    eq(m.viewerCbs.size, 1)
    bounceV()
    eq([rev(), p2.result.current.remountRevision], [9, 0])
    // 3. Offline constant-viewer waits only for contact; late mounts & freedOnly stay fenced.
    p2.unmount()
    const reads0 = m.readViewer.mock.calls.length
    await (setContact(ENV, false), (m.attached = true), miss())
    eq([rev(), m.readViewer.mock.calls.length - reads0, m.viewerCbs.size], [9, 0, 0])
    await up(true)
    eq(rev(), 10)
    for (const hidden of [false, true]) {
      m.attached = false
      void (hidden && intent('reload'))
      const late = await miss2()
      const [before, wakes] = [rev(), m.wakes.length]
      m.attached = true
      void (hidden ? (m.shown = false) : setContact(ENV, false))
      await step(() => late.onMounted())
      eq([rev(), m.shownCbs.size], [before, hidden ? 1 : 0])
      await (hidden ? showAll() : up(true))
      eq([rev(), m.wakes.length], [before + 1, wakes])
    }
    act(() => void ((m.attached = false), reLose(), (m.shown = false)))
    await fail()
    await showAll()
    eq([m.wakes.length, err()], [20, GUEST])
    act(() => void (reLose(), setContact(ENV, false), (m.attached = true)))
    await done()
    eq(rev(), 15)
    await up(true)
    eq([rev(), m.wakes.length], [16, 21])
    // 4. Viewer loss/successor across async recovery + hidden contact/viewer revival + Stop/unmount.
    m.attached = false
    for (const ev of [null, 'teammate'] as const) {
      const g = Promise.withResolvers<void>()
      m.refresh.mockReturnValueOnce(g.promise)
      const before = rev()
      await reMiss()
      emitV(ENV, ev)
      await step(() => g.resolve())
      await fail()
      eq(rev(), before + (ev ? 2 : 1))
      void (!ev && (emitV(ENV, 'own-computer'), eq(rev(), before + 2)))
    }
    let base = rev()
    await (setContact(ENV, false), miss())
    await hideM()
    await up(true)
    eq([rev(), m.shownCbs.size], [base, 1])
    await (setContact(ENV, false), showAll())
    eq([rev(), m.shownCbs.size], [base, 0])
    await up(true)
    eq([rev(), m.shownCbs.size], [base + 1, 0])
    const lateV = await ((m.attached = false), miss2())
    base = rev()
    await hideM(lateV)
    bounceV()
    eq([rev(), m.shownCbs.size], [base, 1])
    await (intent('stop'), showAll())
    eq([rev(), m.shownCbs.size], [base, 0])
    const p3 = mount('page-3', ENV)
    await (setContact(ENV, false), miss(p3.result, 1))
    await ((m.shown = false), up(true))
    eq([p3.result.current.remountRevision, m.shownCbs.size], [0, 1])
    await (p3.unmount(), showAll())
    eq([p3.result.current.remountRevision, m.shownCbs.size], [0, 0])
    // 5. Deferred freedOnly settles missing guest without new IPC; rejected viewer read != null.
    for (const hidden of [false, true]) {
      void (setContact(ENV, true), set(true, true), (m.outcomes.length = 0), reLose())
      const [before, wakes] = [rev(), m.wakes.length]
      void (hidden ? (m.shown = false) : setContact(ENV, false))
      await done()
      await ((m.attached = false), hidden ? showAll() : up(true))
      eq([rev(), m.wakes.length, err(), m.outcomes], [before, wakes, GUEST, [FAIL]])
    }
    void (set(true, true), (m.outcomes.length = 0), reLose(), (m.shown = false))
    await done()
    await (intent('stop'), showAll())
    eq([m.shownCbs.size, m.outcomes], [0, []])
    const reads1 = m.readViewer.mock.calls.length
    m.readViewer.mockRejectedValueOnce(new Error('ipc')).mockRejectedValueOnce(new Error('ipc'))
    base = rev()
    await ((m.attached = false), reMiss())
    eq([rev(), err(), m.readViewer.mock.calls.length - reads1], [base + 1, UNAVAIL, 1])
  })
})
