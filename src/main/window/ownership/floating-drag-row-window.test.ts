import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import {
  FLOATING_DRAG_ROW_FRAME_NAME,
  OWNERSHIP_FLOATING_ROW_CHANNEL
} from '../../../shared/window-ownership/floating-drag-row-contract'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../app-window-registry'
import {
  adoptFloatingDragRow,
  floatingDragRowOpenResponse,
  floatingDragRowView,
  registerFloatingDragRowIpc
} from './floating-drag-row-window'

const { ipc, cursor } = vi.hoisted(() => ({
  ipc: { handlers: new Map<string, (event: unknown, raw: unknown) => void>() },
  cursor: { x: 1500, y: -700 }
}))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: {
    on: (channel: string, handler: (event: unknown, raw: unknown) => void) =>
      ipc.handlers.set(channel, handler),
    removeListener: (channel: string) => ipc.handlers.delete(channel)
  },
  screen: { getCursorScreenPoint: () => cursor }
}))

let nextId = 1

function appWindow(kind: AppWindowKind) {
  const sent: { type: string }[] = []
  const contents = Object.assign(new EventEmitter(), {
    id: nextId++,
    isDestroyed: () => false,
    isCrashed: () => false,
    getZoomFactor: () => 1,
    send: (_channel: string, event: { type: string }) => sent.push(event)
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: () => false,
    getBounds: () => ({ x: 900, y: -1300, width: 740, height: 820 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed members are used.
  registerAppWindow(window as unknown as BrowserWindow, {
    kind,
    restore: 'none',
    windowKey: `${kind}-${contents.id}`
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed members are used.
  return { contents: contents as unknown as WebContents, emitter: contents, sent }
}

/** Has no setVisibleOnAllWorkspaces on purpose: calling it hides Orca's Dock icon, so it must throw here. */
function rowWindow() {
  const state: { destroyed: boolean; visible: boolean; bounds: unknown } = {
    destroyed: false,
    visible: false,
    bounds: null
  }
  const window = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      setWindowOpenHandler: () => {},
      setZoomFactor: () => {}
    }),
    isDestroyed: () => state.destroyed,
    destroy: () => {
      state.destroyed = true
    },
    setIgnoreMouseEvents: () => {},
    setAlwaysOnTop: () => {},
    setBounds: (bounds: unknown) => {
      state.bounds = bounds
    },
    showInactive: () => {
      state.visible = true
    },
    hide: () => {
      state.visible = false
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed members are used.
  return { window: window as unknown as BrowserWindow, state }
}

const PLACE = {
  type: 'place',
  pointer: { x: 0, y: 0 },
  grabX: 100,
  grabY: 60,
  width: 336,
  height: 166
}
const say = (sender: WebContents, message: unknown): void =>
  ipc.handlers.get(OWNERSHIP_FLOATING_ROW_CHANNEL)?.({ sender }, message)

describe('floating drag row window', () => {
  let dispose = (): void => {}

  beforeEach(() => {
    vi.useFakeTimers()
    for (const name of ['ORCA_BACKGROUND_LAUNCH', 'ORCA_E2E_HEADLESS', 'ORCA_E2E_HEADFUL']) {
      vi.stubEnv(name, '')
    }
    resetAppWindowRegistryForTests()
    dispose = registerFloatingDragRowIpc()
  })

  afterEach(() => {
    dispose()
    resetAppWindowRegistryForTests()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('opens only the exact blank row window, from a full window, where it is supported', () => {
    const main = appWindow('main').contents
    const row = { url: 'about:blank', frameName: FLOATING_DRAG_ROW_FRAME_NAME, features: '' }
    expect(floatingDragRowOpenResponse(main, row, 'darwin')).toMatchObject({ action: 'allow' })
    for (const other of [
      { ...row, url: 'https://example.com' },
      { ...row, frameName: '' },
      { ...row, frameName: '_blank' },
      { ...row, features: 'width=100,nodeIntegration=yes' }
    ]) {
      expect(floatingDragRowOpenResponse(main, other, 'darwin')).toBeNull()
    }
    expect(floatingDragRowOpenResponse(main, row, 'win32')).toBeNull()
    expect(floatingDragRowOpenResponse(main, row, 'linux')).toBeNull()
    expect(floatingDragRowOpenResponse(appWindow('dashboard').contents, row, 'darwin')).toBeNull()
  })

  it('places at the real cursor, listens only to its own window, and hides on request', () => {
    const source = appWindow('main')
    const other = appWindow('workspace')
    const { window, state } = rowWindow()
    adoptFloatingDragRow(source.contents, window)
    say(other.contents, PLACE)
    expect(state).toEqual({ destroyed: false, visible: false, bounds: null })

    say(source.contents, PLACE)
    expect(state.visible).toBe(true)
    expect(state.bounds).toEqual({ x: 1400, y: -760, width: 336, height: 166 })
    expect(source.sent).toEqual([{ type: 'shown' }])
    expect(floatingDragRowView.isShownFor(source.contents.id)).toBe(true)

    say(source.contents, { type: 'hide' })
    expect(state.visible).toBe(false)
    expect(floatingDragRowView.isShownFor(source.contents.id)).toBe(false)
  })

  it('never outlives its page: crash, close, reload, a newer row, or silence', () => {
    const endings: ((source: ReturnType<typeof appWindow>) => void)[] = [
      (source) => source.emitter.emit('render-process-gone'),
      (source) => source.emitter.emit('destroyed'),
      (source) =>
        source.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
      (source) => adoptFloatingDragRow(source.contents, rowWindow().window),
      () => vi.advanceTimersByTime(5000)
    ]
    for (const end of endings) {
      const source = appWindow('main')
      const { window, state } = rowWindow()
      adoptFloatingDragRow(source.contents, window)
      say(source.contents, PLACE)
      end(source)
      expect(state.destroyed).toBe(true)
      expect(floatingDragRowView.isShownFor(source.contents.id)).toBe(false)
    }
  })

  it('stays for a pointer held still, as long as the page answers', () => {
    const source = appWindow('main')
    const { window, state } = rowWindow()
    adoptFloatingDragRow(source.contents, window)
    say(source.contents, PLACE)
    for (let second = 0; second < 60; second += 1) {
      vi.advanceTimersByTime(1000)
      expect(source.sent.at(-1)).toEqual({ type: 'ping' })
      say(source.contents, { type: 'alive' })
    }
    expect(state.destroyed).toBe(false)
  })
})
