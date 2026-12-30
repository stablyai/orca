// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { useClientHostedPageAttachment } from './use-client-hosted-page-attachment'

type Viewer = 'own-computer' | 'teammate' | null
type Wake = {
  onMounted: () => void
  onUnavailable: () => void
  options?: { freedOnly?: boolean }
  stopped: boolean
}

const m = vi.hoisted(() => {
  const wakes: Wake[] = []
  const outcomes: string[] = []
  return {
    wakes,
    outcomes,
    shown: true,
    shownCbs: new Set<() => void>(),
    refresh: vi.fn<() => Promise<void>>(async () => {}),
    readViewer: vi.fn<() => Promise<Viewer>>(async () => 'own-computer'),
    viewerCbs: new Set<(e: { environmentId: string; viewer: Viewer }) => void>()
  }
})

vi.mock('../../host-guest/client-pages/browser-client-page-renderer-installation', () => ({
  hasAttachedBrowserClientPage: () => false,
  wakeBrowserClientPage: (
    _p: unknown,
    onMounted: () => void,
    onUnavailable: () => void,
    options?: { freedOnly?: boolean }
  ) => {
    const c: Wake = { onMounted, onUnavailable, options, stopped: false }
    m.wakes.push(c)
    return () => void (c.stopped = true)
  }
}))
vi.mock('../../host-guest/client-pages/browser-client-page-freed-pages', () => ({
  isBrowserClientPageFreed: () => false,
  isBrowserClientPageDiscardPending: () => false
}))
vi.mock('../../host-guest/client-pages/browser-client-page-paint-retention', () => ({
  isBrowserClientPageContainerShown: () => m.shown,
  whenBrowserClientPageContainerShown: (_el: HTMLElement, cb: () => void) =>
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
const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}
const step = (fn: () => void) => act(async () => void (fn(), await flush()))
const mount = (pageId = PAGE, runtimeEnvironmentId = ENV) =>
  renderHook(() =>
    useClientHostedPageAttachment(
      pageId,
      vi.fn(),
      { current: null },
      {
        runtimeEnvironmentId,
        worktreeId: 'repo::/ws',
        mayHostHere: true
      }
    )
  )
const setContact = (envId: string, up: boolean) => {
  const map = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
  map.set(envId, {
    status: up
      ? {
          runtimeId: 'rt-1',
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      : null,
    checkedAt: 1
  })
  useAppStore.setState({ runtimeStatusByEnvironmentId: map })
}

describe('client-hosted page attachment recovery lifecycle', () => {
  let el: HTMLDivElement
  beforeEach(() => {
    m.wakes.length = m.outcomes.length = 0
    m.shown = true
    m.shownCbs.clear()
    m.viewerCbs.clear()
    m.refresh.mockReset().mockResolvedValue(undefined)
    m.readViewer.mockReset().mockResolvedValue('own-computer')
    el = document.body.appendChild(document.createElement('div'))
    const handles = {
      [PAGE]: {
        environmentId: ENV,
        remotePageId: PAGE,
        placement: {
          kind: 'client' as const,
          browserHostClientId: 'desktop-own',
          browserHostGeneration: 1,
          pageHostGeneration: 3
        }
      }
    }
    annotateBrowserPageHandles(handles, [PAGE])
    useAppStore.setState({ remoteBrowserPageHandlesByPageId: handles })
    setContact(ENV, true)
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          browserClientHostViewer: () => m.readViewer(),
          onBrowserClientHostViewerChanged: (
            cb: (e: { environmentId: string; viewer: Viewer }) => void
          ) => (m.viewerCbs.add(cb), () => void m.viewerCbs.delete(cb))
        }
      }
    })
  })
  afterEach(() => void (cleanup(), el.remove(), vi.unstubAllGlobals()))

  it('bounds repeated reopen failures to 1 freedOnly wake and preserves Reload across Stop', async () => {
    const gate = Promise.withResolvers<void>()
    m.refresh.mockReturnValueOnce(gate.promise)
    const { result } = mount()

    act(() => result.current.recoverLostGuest(el, 3))
    act(() => void (m.wakes[0]!.onMounted(), result.current.setAttachmentError(null)))
    act(() => result.current.recoverLostGuest(el, 3))
    expect([
      m.wakes.length,
      m.wakes[0]?.options,
      result.current.attachmentError,
      m.outcomes
    ]).toEqual([
      1,
      { freedOnly: true },
      'browser_client_page_guest_unavailable',
      ['client_hosted_page_recover_wake_failed']
    ])

    act(() => result.current.reloadRecovery.onGuestMissing?.('reload'))
    act(() => void result.current.wakeWhenShown(el, 3, UNAVAIL))
    act(() => result.current.reloadRecovery.onGuestMissing?.('stop'))
    expect(m.wakes[1]?.stopped).toBe(true)
    expect(result.current.reloadRecovery.onGuestMissing).toBeDefined()
    act(() => result.current.reloadRecovery.onGuestMissing?.('reload'))
    expect(result.current.remountRevision).toBe(3)

    act(() => void result.current.wakeWhenShown(el, 3, UNAVAIL))
    await step(() => m.wakes[2]!.onUnavailable())
    act(() => result.current.reloadRecovery.onGuestMissing?.('stop'))
    gate.resolve()
    await act(flush)
    expect(m.wakes).toHaveLength(3)
    act(() => result.current.reloadRecovery.onGuestMissing?.('reload'))
    expect(result.current.remountRevision).toBe(4)
  })

  it('fences hide/contact loss during final wake, records ok on settled nav, and shares 1 viewer listener', async () => {
    const { result } = mount()
    act(() => void result.current.wakeWhenShown(el, 3, UNAVAIL))
    await step(() => m.wakes[0]!.onUnavailable())
    m.shown = false
    await step(() => m.wakes[1]!.onUnavailable())
    expect([
      m.wakes[0]?.stopped,
      result.current.attachmentError,
      m.outcomes,
      m.shownCbs.size
    ]).toEqual([true, null, [], 1])

    m.shown = true
    await step(() => Array.from(m.shownCbs).forEach((cb) => (m.shownCbs.delete(cb), cb())))
    act(() => setContact(ENV, false))
    await step(() => m.wakes[2]!.onMounted())
    expect([result.current.remountRevision, m.outcomes]).toEqual([0, []])

    await step(() => setContact(ENV, true))
    act(() => void (m.wakes[3]!.onMounted(), result.current.noteSettledNavigation()))
    expect([result.current.remountRevision, m.outcomes]).toEqual([
      1,
      ['client_hosted_page_recover_ok']
    ])

    // In-between viewer arrival + 2nd loss/return cycle via 1 shared bridge listener across 2 panes.
    let reads = 0
    m.readViewer.mockImplementation(async () => (++reads <= 2 ? null : 'own-computer'))
    act(() => void result.current.wakeWhenShown(el, 3, UNAVAIL))
    await step(() => m.wakes[4]!.onUnavailable())
    expect(result.current.remountRevision).toBe(2)

    m.readViewer.mockResolvedValue('own-computer')
    setContact('env-2', true)
    const p2 = mount('page-2', 'env-2')
    for (const [hook, gen, i] of [
      [result, 3, 5],
      [p2.result, 1, 7]
    ] as const) {
      act(() => void hook.current.wakeWhenShown(el, gen, UNAVAIL))
      await step(() => m.wakes[i]!.onUnavailable())
      await step(() => m.wakes[i + 1]!.onUnavailable())
    }
    expect(m.viewerCbs.size).toBe(1)
    act(() => {
      for (const viewer of [null, 'own-computer'] as const) {
        Array.from(m.viewerCbs).forEach((cb) => cb({ environmentId: ENV, viewer }))
      }
    })
    expect([result.current.remountRevision, p2.result.current.remountRevision]).toEqual([3, 0])
  })
})
