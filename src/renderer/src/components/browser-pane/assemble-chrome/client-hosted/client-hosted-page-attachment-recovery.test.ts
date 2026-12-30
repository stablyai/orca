// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { useClientHostedPageAttachment } from './use-client-hosted-page-attachment'

type V = 'own-computer' | 'teammate' | null
type Fn = () => void
type Opts = { freedOnly?: boolean }
type Wake = { onMounted: Fn; onUnavailable: Fn; options?: Opts; stopped: boolean }
const m = vi.hoisted(() => {
  const wakes: Wake[] = []
  const outcomes: string[] = []
  return {
    wakes,
    outcomes,
    shown: true,
    attached: false,
    shownCbs: new Set<Fn>(),
    refresh: vi.fn<() => Promise<void>>(async () => {}),
    readViewer: vi.fn<() => Promise<V>>(async () => 'own-computer'),
    viewerCbs: new Set<(e: { environmentId: string; viewer: V }) => void>()
  }
})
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

const ENV = 'env-1'
const PAGE = 'page-1'
const UNAVAIL = 'browser_client_page_renderer_visible_page_unavailable'
const GUEST_UNAVAIL = 'browser_client_page_guest_unavailable'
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
const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}
const step = (fn: Fn) => act(async () => void (fn(), await flush()))
const mount = (p = PAGE, runtimeEnvironmentId = ENV) =>
  renderHook(() =>
    useClientHostedPageAttachment(
      p,
      vi.fn(),
      { current: null },
      {
        runtimeEnvironmentId,
        worktreeId: 'repo::/ws',
        mayHostHere: true
      }
    )
  )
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

describe('client-hosted page attachment recovery lifecycle', () => {
  let el: HTMLDivElement
  beforeEach(() => {
    m.wakes.length = m.outcomes.length = 0
    Object.assign(m, { shown: true, attached: false })
    m.shownCbs.clear()
    m.viewerCbs.clear()
    m.refresh.mockReset().mockResolvedValue(undefined)
    m.readViewer.mockReset().mockResolvedValue('own-computer')
    el = document.body.appendChild(document.createElement('div'))
    const handles = { [PAGE]: { environmentId: ENV, remotePageId: PAGE, placement: P3 } }
    useAppStore.setState({
      remoteBrowserPageHandlesByPageId: annotateBrowserPageHandles(handles, [PAGE])
    })
    setContact(ENV, true)
    const onViewer = (cb: (e: { environmentId: string; viewer: V }) => void) => (
      m.viewerCbs.add(cb),
      () => void m.viewerCbs.delete(cb)
    )
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          browserClientHostViewer: () => m.readViewer(),
          onBrowserClientHostViewerChanged: onViewer
        }
      }
    })
  })
  afterEach(() => void (cleanup(), el.remove(), vi.unstubAllGlobals()))

  it('bounds reopen failures, preserves Reload across Stop, fences hide/contact/late-mounts, and shares 1 viewer listener', async () => {
    const { result: r } = mount()
    const doIntent = (i: 'stop' | 'reload') =>
      act(() => r.current.reloadRecovery.onGuestMissing?.(i))
    const wake = (h = r, g = 3) => act(() => void h.current.wakeWhenShown(el, g, UNAVAIL))
    const lose = () => act(() => r.current.recoverLostGuest(el, 3))
    const rev = () => r.current.remountRevision
    const fail = (i = m.wakes.length - 1) => step(() => m.wakes[i]!.onUnavailable())
    const done = (i = m.wakes.length - 1) => step(() => m.wakes[i]!.onMounted())
    const missBoth = async (h = r, g = 3) => {
      wake(h, g)
      await fail()
      await fail()
      return m.wakes.at(-1)!
    }
    const reloadWake = () => act(() => void (doIntent('reload'), wake()))
    const reloadLose = () => act(() => void (doIntent('reload'), lose()))

    // 1. Bounded unmarked-loss freedOnly + Stop/Reload + generation-scoped telemetry.
    act(() => void (lose(), m.wakes[0]!.onMounted(), r.current.setAttachmentError(null), lose()))
    expect(m.wakes.map((w) => w.options)).toEqual([{ freedOnly: true }])
    expect(r.current.attachmentError).toBe(GUEST_UNAVAIL)
    expect(m.outcomes).toEqual(['client_hosted_page_recover_wake_failed'])
    act(() => void (doIntent('reload'), wake(), doIntent('stop')))
    expect(m.wakes[1]?.stopped && Boolean(r.current.reloadRecovery.onGuestMissing)).toBe(true)
    const g0 = Promise.withResolvers<void>()
    m.refresh.mockReturnValueOnce(g0.promise)
    reloadWake()
    expect(rev()).toBe(3)
    await fail()
    await step(() => (doIntent('stop'), g0.resolve()))
    expect(m.wakes).toHaveLength(3)
    m.outcomes.length = 0
    act(() => void (reloadLose(), doIntent('stop'), r.current.noteSettledNavigation(4)))
    reloadLose()
    act(() => void (m.wakes.at(-1)!.onMounted(), r.current.setAttachmentError(null)))
    act(() => r.current.noteSettledNavigation(4))
    expect(m.outcomes).toEqual([])

    // 2. Hide/contact fencing during final wake + settled nav ok + viewer catch-up + 1 shared bridge.
    reloadWake()
    await fail()
    m.shown = false
    await fail()
    expect([m.wakes[5]?.stopped, r.current.attachmentError, m.shownCbs.size]).toEqual([
      true,
      null,
      1
    ])
    await step(() => ((m.shown = true), show()))
    await step(() => (setContact(ENV, false), m.wakes.at(-1)!.onMounted()))
    expect([rev(), m.outcomes]).toEqual([6, []])
    await step(() => setContact(ENV, true))
    act(() => void (m.wakes.at(-1)!.onMounted(), r.current.noteSettledNavigation(3)))
    expect([rev(), m.outcomes]).toEqual([7, ['client_hosted_page_recover_ok']])
    let reads = 0
    m.readViewer.mockImplementation(async () => (++reads <= 2 ? null : 'own-computer'))
    wake()
    await fail()
    expect(rev()).toBe(8)
    m.readViewer.mockResolvedValue('own-computer')
    setContact('env-2', true)
    const p2 = mount('page-2', 'env-2')
    await missBoth(r, 3)
    await missBoth(p2.result, 1)
    expect(m.viewerCbs.size).toBe(1)
    emitV(ENV, null)
    emitV(ENV, 'own-computer')
    expect([rev(), p2.result.current.remountRevision]).toEqual([9, 0])

    // 3. Offline constant-viewer waits only for contact; late mounts & freedOnly stay fenced.
    p2.unmount()
    const readsBefore = m.readViewer.mock.calls.length
    act(() => void (setContact(ENV, false), (m.attached = true), wake()))
    await fail()
    expect([rev(), m.readViewer.mock.calls.length - readsBefore, m.viewerCbs.size]).toEqual([
      9, 0, 0
    ])
    await step(() => setContact(ENV, true))
    expect(rev()).toBe(10)
    for (const hidden of [false, true]) {
      m.attached = false
      void (hidden && doIntent('reload'))
      const late = await missBoth()
      const [before, wakes] = [rev(), m.wakes.length]
      m.attached = true
      void (hidden ? (m.shown = false) : setContact(ENV, false))
      await step(() => late.onMounted())
      expect([rev(), m.shownCbs.size]).toEqual([before, hidden ? 1 : 0])
      await step(() => (hidden ? ((m.shown = true), show()) : setContact(ENV, true)))
      expect([rev(), m.wakes.length]).toEqual([before + 1, wakes])
    }
    act(() => void ((m.attached = false), reloadLose(), (m.shown = false)))
    await fail()
    await step(() => ((m.shown = true), show()))
    expect([m.wakes.length, r.current.attachmentError]).toEqual([20, GUEST_UNAVAIL])
    act(() => void (reloadLose(), setContact(ENV, false), (m.attached = true)))
    await done()
    expect(rev()).toBe(15)
    await step(() => setContact(ENV, true))
    expect([rev(), m.wakes.length]).toEqual([16, 21])

    // 4. Viewer loss and direct distinct successor across async recovery.
    m.attached = false
    for (const ev of [null, 'teammate'] as const) {
      const g = Promise.withResolvers<void>()
      m.refresh.mockReturnValueOnce(g.promise)
      const before = rev()
      reloadWake()
      await fail()
      emitV(ENV, ev)
      await step(() => g.resolve())
      await fail()
      expect(rev()).toBe(before + (ev ? 2 : 1))
      void (!ev && (emitV(ENV, 'own-computer'), expect(rev()).toBe(before + 2)))
    }
  })
})
