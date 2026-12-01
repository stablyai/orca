import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import type { Store } from '../persistence/loading-store/store'

// In-process at the real entry point: registerMemoryHandlers on a capturing registrar. Electron,
// the collector and the desktop surface are doubles; routing, admission, leases and the status bar
// refresh gate are the real modules.
const fakes = vi.hoisted(() => {
  const state: {
    surfaceVisible: boolean
    windows: Map<number, FakeWindow>
    collectAccepted: ReturnType<typeof vi.fn> | null
    collectShared: ReturnType<typeof vi.fn> | null
  } = { surfaceVisible: true, windows: new Map(), collectAccepted: null, collectShared: null }
  type FakeWindow = {
    focused: boolean
    visible: boolean
    minimized: boolean
    isDestroyed: () => boolean
    isFocused: () => boolean
    isVisible: () => boolean
    isMinimized: () => boolean
  }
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

function window(
  id: number,
  state: Partial<{ focused: boolean; visible: boolean; minimized: boolean }> = {}
) {
  const w = {
    focused: state.focused ?? true,
    visible: state.visible ?? true,
    minimized: state.minimized ?? false,
    isDestroyed: () => false,
    isFocused: () => w.focused,
    isVisible: () => w.visible,
    isMinimized: () => w.minimized
  }
  fakes.windows.set(id, w)
  return w
}

const TOP_FRAME = { parent: null }
const SUBFRAME = { parent: TOP_FRAME }

function event(id: number, senderFrame: { parent: unknown } | null = TOP_FRAME) {
  return {
    sender: { id, isDestroyed: () => false, on: () => {}, once: () => {} },
    senderFrame
  }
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

beforeEach(() => {
  handlers = new Map()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, { run: listener })
    }
  }
  fakes.windows.clear()
  fakes.surfaceVisible = true
  fakes.collectAccepted = vi.fn(() => Promise.resolve(completeSnapshot()))
  fakes.collectShared = vi.fn(() => Promise.resolve(completeSnapshot()))
  // The collector is a double, so no handler under test reads the store.
  const store: Store = Object.create(null)
  registerMemoryHandlers(store, registrar)
})

afterEach(() => {
  resetResourceViewLeasesForTest()
  resetStatusBarRefreshForTest()
})

describe('memory:getSnapshot routing', () => {
  it('refuses malformed or conflicting flags before any route runs', async () => {
    window(1)
    for (const admission of [
      { statusBarRefresh: 'yes' },
      { statusBarRefresh: true, resourceManagerView: true },
      { resourceManagerView: 1 },
      {},
      null
    ]) {
      await expect(invoke('memory:getSnapshot', event(1), admission)).rejects.toThrow(
        'invalid_admission'
      )
    }
    expect(fakes.collectAccepted).not.toHaveBeenCalled()
    expect(fakes.collectShared).not.toHaveBeenCalled()
  })

  it('keeps omitted (operational) requests and the visible Resources view working', async () => {
    await invoke('memory:getSnapshot', event(1))
    await invoke('memory:getSnapshot', event(1), { resourceManagerView: true })
    expect(fakes.collectAccepted).toHaveBeenCalledTimes(2)
    fakes.surfaceVisible = false
    await expect(
      invoke('memory:getSnapshot', event(1), { resourceManagerView: true })
    ).rejects.toThrow('view_not_visible')
  })

  it('admits a status bar sweep only from a focused, shown top frame of an Orca window', async () => {
    window(1)
    window(2, { focused: false })
    window(3, { minimized: true })
    await expect(
      invoke('memory:getSnapshot', event(1, SUBFRAME), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    // A frame that navigated away: Electron reports no sender frame.
    await expect(
      invoke('memory:getSnapshot', event(1, null), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    await expect(
      invoke('memory:getSnapshot', event(2), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    await expect(
      invoke('memory:getSnapshot', event(3), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    await expect(
      invoke('memory:getSnapshot', event(4), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    expect(fakes.collectShared).not.toHaveBeenCalled()
    await invoke('memory:getSnapshot', event(1), { statusBarRefresh: true })
    expect(fakes.collectShared).toHaveBeenCalledTimes(1)
  })

  it('withholds the answer from a window that blurred while its fresh sweep ran', async () => {
    const w = window(1)
    fakes.collectShared = vi.fn(() => {
      w.focused = false
      return Promise.resolve(completeSnapshot())
    })
    await expect(
      invoke('memory:getSnapshot', event(1), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    expect(fakes.collectShared).toHaveBeenCalledTimes(1)
  })

  it('starts no status bar sweep while a Resources lease holds', async () => {
    window(1)
    window(2)
    await expect(invoke('memory:setResourceViewActive', event(2), true, 1)).resolves.toBe(true)
    await expect(
      invoke('memory:getSnapshot', event(1), { statusBarRefresh: true })
    ).rejects.toThrow('status_bar_refresh_skipped')
    expect(fakes.collectShared).not.toHaveBeenCalled()
  })
})

describe('memory:setResourceViewActive', () => {
  it('takes only an exact boolean and a positive integer sequence', async () => {
    window(1)
    for (const [active, sequence, error] of [
      ['true', 1, 'invalid_lease_request'],
      [1, 1, 'invalid_lease_request'],
      [true, 0, 'invalid_lease_sequence'],
      [true, -1, 'invalid_lease_sequence'],
      [true, 1.5, 'invalid_lease_sequence'],
      [true, '1', 'invalid_lease_sequence']
    ] as const) {
      await expect(
        invoke('memory:setResourceViewActive', event(1), active, sequence)
      ).rejects.toThrow(error)
    }
    expect(hasResourceViewLease()).toBe(false)
  })

  it('refuses a subframe, a retired document and a non-window sender', async () => {
    window(1)
    await expect(
      invoke('memory:setResourceViewActive', event(1, SUBFRAME), true, 1)
    ).rejects.toThrow('untrusted_lease_sender')
    await expect(invoke('memory:setResourceViewActive', event(1, null), true, 1)).rejects.toThrow(
      'untrusted_lease_sender'
    )
    await expect(invoke('memory:setResourceViewActive', event(9), true, 1)).rejects.toThrow(
      'untrusted_lease_sender'
    )
    expect(hasResourceViewLease()).toBe(false)
  })

  it('a retired document cannot close a lease the current one holds', async () => {
    window(1)
    await invoke('memory:setResourceViewActive', event(1), true, 1)
    await expect(invoke('memory:setResourceViewActive', event(1, null), false, 9)).rejects.toThrow(
      'untrusted_lease_sender'
    )
    expect(hasResourceViewLease()).toBe(true)
  })

  it('opens only from a shown window, and stops counting once hidden or minimized', async () => {
    const hidden = window(1, { visible: false })
    await expect(invoke('memory:setResourceViewActive', event(1), true, 1)).resolves.toBe(false)
    expect(hasResourceViewLease()).toBe(false)
    hidden.visible = true
    await expect(invoke('memory:setResourceViewActive', event(1), true, 2)).resolves.toBe(true)
    expect(hasResourceViewLease()).toBe(true)
    // Main reads the window itself; the renderer never has to send its close.
    hidden.minimized = true
    expect(hasResourceViewLease()).toBe(false)
  })
})
