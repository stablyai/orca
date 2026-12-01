import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import type { Store } from '../persistence/loading-store/store'

// In-process at the real entry point: registerMemoryHandlers on a capturing registrar. Electron,
// the collector and the desktop surface are doubles; routing, admission, leases and the status bar
// refresh gate are the real modules.
type Frame = { parent: Frame | null }
type Contents = {
  id: number
  mainFrame: Frame
  isDestroyed: () => boolean
  on: (event: string, listener: () => void) => unknown
  once: (event: string, listener: () => void) => unknown
  emit: (event: string) => void
}
type CollectFake = Mock<(...args: unknown[]) => Promise<MemorySnapshot>>
type FakeWindow = {
  webContents: Contents
  focused: boolean
  visible: boolean
  minimized: boolean
  isDestroyed: () => boolean
  isFocused: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
}

const fakes = vi.hoisted(() => {
  const state: {
    surfaceVisible: boolean
    // Keyed by WebContents id: the window that contents belongs to.
    windows: Map<number, FakeWindow>
    collectAccepted: CollectFake | null
    collectShared: CollectFake | null
  } = { surfaceVisible: true, windows: new Map(), collectAccepted: null, collectShared: null }
  return state
})

vi.mock('electron', () => ({
  ipcMain: { handle: () => {} },
  BrowserWindow: {
    fromWebContents: (contents: { id: number }) => fakes.windows.get(contents.id) ?? null
  }
}))
vi.mock('../runtime/construction/runtime-desktop-surface', () => ({
  getRuntimeDesktopSurface: () => ({ isResourceViewVisible: () => fakes.surfaceVisible })
}))
vi.mock('../perf-notices/perf-notice-signals', () => ({
  readPerfNoticeSignals: () => Promise.resolve(null),
  countHiddenBrowserPages: () => 0
}))
vi.mock('../memory/collector', () => ({
  collectAcceptedMemorySnapshot: (...args: unknown[]) => fakes.collectAccepted?.(...args),
  collectSharedSnapshot: (...args: unknown[]) => fakes.collectShared?.(...args),
  lastAcceptedMemorySnapshot: () => null,
  isMemorySnapshotInFlight: () => false
}))

const { registerMemoryHandlers } = await import('./memory')
const { hasResourceViewLease, resetResourceViewLeasesForTest } =
  await import('../memory/resource-view-leases')
const { resetStatusBarRefreshForTest } = await import('../memory/status-bar-memory-refresh')
const { emptyMemorySnapshot } = await import('../memory/memory-snapshot-values')

function completeSnapshot(): MemorySnapshot {
  const empty = emptyMemorySnapshot()
  return { ...empty, app: { ...empty.app, memory: 1, complete: true } }
}

let nextId = 1

function contents(): Contents {
  const events = new EventEmitter()
  return {
    id: nextId++,
    mainFrame: { parent: null },
    isDestroyed: () => false,
    on: (event, listener) => events.on(event, listener),
    once: (event, listener) => events.once(event, listener),
    emit: (event) => {
      events.emit(event)
    }
  }
}

/** An Orca window and its own WebContents. */
function window(state: Partial<{ focused: boolean; visible: boolean; minimized: boolean }> = {}) {
  const own = contents()
  const w: FakeWindow = {
    webContents: own,
    focused: state.focused ?? true,
    visible: state.visible ?? true,
    minimized: state.minimized ?? false,
    isDestroyed: () => false,
    isFocused: () => w.focused,
    isVisible: () => w.visible,
    isMinimized: () => w.minimized
  }
  fakes.windows.set(own.id, w)
  return w
}

/** A view embedded in `host`: its WebContents resolves to the window but isn't the window's own. */
function embeddedView(host: FakeWindow): Contents {
  const view = contents()
  fakes.windows.set(view.id, host)
  return view
}

function event(sender: Contents, senderFrame: Frame | null = sender.mainFrame) {
  return { sender, senderFrame }
}

// Method syntax: the doubles stand in for IpcMainInvokeEvent, which TypeScript checks bivariantly here.
type CapturedHandler = { run(event: unknown, ...args: unknown[]): unknown }
let handlers: Map<string, CapturedHandler>

function invoke(
  channel: string,
  ev: ReturnType<typeof event>,
  ...args: unknown[]
): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) {
    throw new Error(`no handler for ${channel}`)
  }
  try {
    return Promise.resolve(handler.run(ev, ...args))
  } catch (error) {
    return Promise.reject(error)
  }
}

const statusBar = { statusBarRefresh: true }

beforeEach(() => {
  handlers = new Map()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, { run: listener })
    }
  }
  fakes.windows.clear()
  fakes.surfaceVisible = true
  fakes.collectAccepted = vi.fn<(...args: unknown[]) => Promise<MemorySnapshot>>(() =>
    Promise.resolve(completeSnapshot())
  )
  fakes.collectShared = vi.fn<(...args: unknown[]) => Promise<MemorySnapshot>>(() =>
    Promise.resolve(completeSnapshot())
  )
  // The collector is a double, so no handler under test reads the store.
  const store: Store = Object.create(null)
  registerMemoryHandlers(store, registrar)
})

afterEach(() => {
  resetResourceViewLeasesForTest()
  resetStatusBarRefreshForTest()
})

/** Senders that must never be trusted, for a window `w`. */
function untrustedEvents(w: FakeWindow) {
  const own = w.webContents
  return [
    ['a subframe', event(own, { parent: own.mainFrame })],
    ['a stale main frame (the document navigated)', event(own, { parent: null })],
    ['a retired document (no sender frame)', event(own, null)],
    ['a view embedded in the window', event(embeddedView(w))],
    ['a WebContents with no window', event(contents())]
  ] as const
}

describe('memory:getSnapshot routing', () => {
  it('refuses malformed or conflicting flags before any route runs', async () => {
    const w = window()
    for (const admission of [
      { statusBarRefresh: 'yes' },
      { statusBarRefresh: true, resourceManagerView: true },
      { resourceManagerView: 1 },
      {},
      null
    ]) {
      await expect(invoke('memory:getSnapshot', event(w.webContents), admission)).rejects.toThrow(
        'invalid_admission'
      )
    }
    expect(fakes.collectAccepted).not.toHaveBeenCalled()
    expect(fakes.collectShared).not.toHaveBeenCalled()
  })

  it('keeps omitted (operational) requests and the visible Resources view working', async () => {
    const w = window()
    await invoke('memory:getSnapshot', event(w.webContents))
    await invoke('memory:getSnapshot', event(w.webContents), { resourceManagerView: true })
    expect(fakes.collectAccepted).toHaveBeenCalledTimes(2)
    fakes.surfaceVisible = false
    await expect(
      invoke('memory:getSnapshot', event(w.webContents), { resourceManagerView: true })
    ).rejects.toThrow('view_not_visible')
  })

  it('admits a status bar sweep only from the exact current main frame of a window’s own contents', async () => {
    const w = window()
    for (const [, untrusted] of untrustedEvents(w)) {
      await expect(invoke('memory:getSnapshot', untrusted, statusBar)).rejects.toThrow(
        'status_bar_refresh_skipped'
      )
    }
    for (const state of [{ focused: false }, { minimized: true }, { visible: false }]) {
      const ineligible = window(state)
      await expect(
        invoke('memory:getSnapshot', event(ineligible.webContents), statusBar)
      ).rejects.toThrow('status_bar_refresh_skipped')
    }
    expect(fakes.collectShared).not.toHaveBeenCalled()
    await invoke('memory:getSnapshot', event(w.webContents), statusBar)
    expect(fakes.collectShared).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'blurs',
      (w: FakeWindow) => {
        w.focused = false
      }
    ],
    [
      'navigates (its main frame changes)',
      (w: FakeWindow) => {
        w.webContents.mainFrame = { parent: null }
      }
    ]
  ])(
    'withholds the answer from a window that %s while its fresh sweep ran',
    async (_change, change) => {
      const w = window()
      fakes.collectShared = vi.fn<(...args: unknown[]) => Promise<MemorySnapshot>>(() => {
        change(w)
        return Promise.resolve(completeSnapshot())
      })
      await expect(invoke('memory:getSnapshot', event(w.webContents), statusBar)).rejects.toThrow(
        'status_bar_refresh_skipped'
      )
      expect(fakes.collectShared).toHaveBeenCalledTimes(1)
    }
  )

  it('starts no status bar sweep while a Resources lease holds', async () => {
    const badge = window()
    const panel = window()
    await expect(
      invoke('memory:setResourceViewActive', event(panel.webContents), true, 1)
    ).resolves.toBe(true)
    await expect(invoke('memory:getSnapshot', event(badge.webContents), statusBar)).rejects.toThrow(
      'status_bar_refresh_skipped'
    )
    expect(fakes.collectShared).not.toHaveBeenCalled()
  })
})

describe('memory:setResourceViewActive', () => {
  it('takes only an exact boolean and a positive integer sequence', async () => {
    const w = window()
    for (const [active, sequence, error] of [
      ['true', 1, 'invalid_lease_request'],
      [1, 1, 'invalid_lease_request'],
      [true, 0, 'invalid_lease_sequence'],
      [true, -1, 'invalid_lease_sequence'],
      [true, 1.5, 'invalid_lease_sequence'],
      [true, '1', 'invalid_lease_sequence']
    ] as const) {
      await expect(
        invoke('memory:setResourceViewActive', event(w.webContents), active, sequence)
      ).rejects.toThrow(error)
    }
    expect(hasResourceViewLease()).toBe(false)
  })

  it('refuses every untrusted sender', async () => {
    const w = window()
    for (const [, untrusted] of untrustedEvents(w)) {
      await expect(invoke('memory:setResourceViewActive', untrusted, true, 1)).rejects.toThrow(
        'untrusted_lease_sender'
      )
    }
    expect(hasResourceViewLease()).toBe(false)
  })

  it('a retired document cannot close a lease the current one holds', async () => {
    const w = window()
    await invoke('memory:setResourceViewActive', event(w.webContents), true, 1)
    await expect(
      invoke('memory:setResourceViewActive', event(w.webContents, null), false, 9)
    ).rejects.toThrow('untrusted_lease_sender')
    expect(hasResourceViewLease()).toBe(true)
  })

  it('opens only from a shown window, and stops counting once hidden or minimized', async () => {
    const w = window({ visible: false })
    await expect(
      invoke('memory:setResourceViewActive', event(w.webContents), true, 1)
    ).resolves.toBe(false)
    expect(hasResourceViewLease()).toBe(false)
    w.visible = true
    await expect(
      invoke('memory:setResourceViewActive', event(w.webContents), true, 2)
    ).resolves.toBe(true)
    // Main reads the window itself; the renderer never has to send its close.
    w.minimized = true
    expect(hasResourceViewLease()).toBe(false)
  })

  it('a panel that stops responding keeps ownership, and resumes with the same generation', async () => {
    const panel = window()
    const badge = window()
    await invoke('memory:setResourceViewActive', event(panel.webContents), true, 1)
    panel.webContents.emit('unresponsive')
    // Still owned: the other window's status bar starts nothing.
    expect(hasResourceViewLease()).toBe(true)
    await expect(invoke('memory:getSnapshot', event(badge.webContents), statusBar)).rejects.toThrow(
      'status_bar_refresh_skipped'
    )
    panel.webContents.emit('responsive')
    // The recovered panel's sequence still counts on from the generation main kept.
    await expect(
      invoke('memory:setResourceViewActive', event(panel.webContents), false, 1)
    ).resolves.toBe(false)
    expect(hasResourceViewLease()).toBe(true)
    await invoke('memory:setResourceViewActive', event(panel.webContents), false, 2)
    expect(hasResourceViewLease()).toBe(false)
    await invoke('memory:getSnapshot', event(badge.webContents), statusBar)
    expect(fakes.collectShared).toHaveBeenCalledTimes(1)
  })
})
