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
import { throwLikeDestroyed } from './destroyed-window.test-fixture'
import { installPrivilegedWindowNavigationPolicy } from '../security/privileged-window-navigation'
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
  screen: { getCursorScreenPoint: () => cursor },
  shell: { openExternal: async () => {} }
}))

let nextId = 1

function appWindow(kind: AppWindowKind) {
  const sent: { type: string }[] = []
  const id = nextId++
  let destroyed = false
  const contents = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => destroyed,
    isCrashed: () => false,
    getZoomFactor: () => 1,
    setWindowOpenHandler: () => {},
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
    windowKey: `${kind}-${id}`
  })
  const close = (): void => {
    destroyed = true
    throwLikeDestroyed(contents)
    throwLikeDestroyed(window)
    contents.emit('destroyed')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stubbed members are used.
  return { id, contents: contents as unknown as WebContents, emitter: contents, sent, close }
}

/** Has no setVisibleOnAllWorkspaces on purpose: calling it hides Orca's Dock icon, so it must throw here. */
function rowWindow() {
  const state: { destroyed: boolean; visible: boolean; bounds: unknown } = {
    destroyed: false,
    visible: false,
    bounds: null
  }
  const webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: () => {},
    setZoomFactor: () => {}
  })
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => state.destroyed,
    destroy: () => {
      state.destroyed = true
      throwLikeDestroyed(webContents)
      throwLikeDestroyed(window)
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
    expect(floatingDragRowView.isShownFor(source.id)).toBe(true)

    say(source.contents, { type: 'hide' })
    expect(state.visible).toBe(false)
    expect(floatingDragRowView.isShownFor(source.id)).toBe(false)
  })

  it('never outlives its page: crash, close, reload, a newer row, or silence', () => {
    const endings: ((source: ReturnType<typeof appWindow>) => void)[] = [
      (source) => source.emitter.emit('render-process-gone'),
      (source) => source.close(),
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
      expect(floatingDragRowView.isShownFor(source.id)).toBe(false)
    }
  })

  it('survives being told twice about the same new window', () => {
    const source = appWindow('workspace')
    // Windows after the first once had this policy installed twice, and the second call closed the row it was given.
    installPrivilegedWindowNavigationPolicy(source.contents)
    installPrivilegedWindowNavigationPolicy(source.contents)
    const { window, state } = rowWindow()
    source.emitter.emit('did-create-window', window)
    say(source.contents, PLACE)
    expect(state).toMatchObject({ destroyed: false, visible: true })
  })

  it('closes the row instead of throwing, whichever native call or message is bad', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fail = (): never => {
      throw new TypeError('Object has been destroyed')
    }
    for (const method of ['setIgnoreMouseEvents', 'setAlwaysOnTop', 'setBounds', 'showInactive']) {
      const source = appWindow('main')
      const { window, state } = rowWindow()
      Object.assign(window, { [method]: fail })
      logged.mockClear()
      adoptFloatingDragRow(source.contents, window)
      say(source.contents, PLACE)
      expect(logged, method).toHaveBeenCalledOnce()
      expect(state.destroyed, method).toBe(true)
      expect(floatingDragRowView.isShownFor(source.id)).toBe(false)
    }

    for (const bad of [
      { ...PLACE, width: 0 },
      { ...PLACE, height: 100_000 },
      { ...PLACE, grabX: Number.NaN },
      { ...PLACE, pointer: null },
      { type: 'close' },
      null
    ]) {
      const source = appWindow('main')
      const { window, state } = rowWindow()
      adoptFloatingDragRow(source.contents, window)
      say(source.contents, bad)
      expect(state).toEqual({ destroyed: true, visible: false, bounds: null })
    }

    const source = appWindow('main')
    adoptFloatingDragRow(source.contents, rowWindow().window)
    say(source.contents, PLACE)
    Object.assign(source.emitter, { send: fail })
    vi.advanceTimersByTime(1000)
    expect(floatingDragRowView.isShownFor(source.id)).toBe(false)

    const gone = rowWindow()
    gone.window.destroy()
    adoptFloatingDragRow(source.contents, gone.window)
    vi.restoreAllMocks()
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
