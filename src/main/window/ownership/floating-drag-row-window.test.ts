import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import {
  floatingDragRowFrameName,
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
  installFloatingDragRow
} from './floating-drag-row-window'

const { ipc, cursor, power, screen } = await vi.hoisted(async () => ({
  ipc: { handlers: new Map<string, (event: unknown, raw: unknown) => void>() },
  cursor: { x: 1500, y: -700 },
  power: new (await import('node:events')).EventEmitter(),
  screen: new (await import('node:events')).EventEmitter()
}))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: {
    on: (channel: string, handler: (event: unknown, raw: unknown) => void) =>
      ipc.handlers.set(channel, handler),
    removeListener: (channel: string) => ipc.handlers.delete(channel)
  },
  powerMonitor: power,
  screen: Object.assign(screen, { getCursorScreenPoint: () => cursor }),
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

const FRAME = floatingDragRowFrameName(7)
const PLACE = {
  type: 'place',
  drag: 7,
  pointer: { x: 0, y: 0 },
  grabX: 100,
  grabY: 60,
  width: 336,
  height: 166,
  released: false
}
const say = (sender: WebContents, message: unknown): void =>
  ipc.handlers.get(OWNERSHIP_FLOATING_ROW_CHANNEL)?.({ sender }, message)

describe('floating drag row window', () => {
  let row: ReturnType<typeof installFloatingDragRow> = null

  beforeEach(() => {
    vi.useFakeTimers()
    for (const name of ['ORCA_BACKGROUND_LAUNCH', 'ORCA_E2E_HEADLESS', 'ORCA_E2E_HEADFUL']) {
      vi.stubEnv(name, '')
    }
    resetAppWindowRegistryForTests()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    row = installFloatingDragRow()
  })

  afterEach(() => {
    row?.dispose()
    resetAppWindowRegistryForTests()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('opens only the exact blank row window, from a full window, where it is supported', () => {
    const main = appWindow('main').contents
    const open = { url: 'about:blank', frameName: FRAME, features: '' }
    expect(floatingDragRowOpenResponse(main, open)).toMatchObject({ action: 'allow' })
    for (const other of [
      { ...open, url: 'https://example.com' },
      { ...open, frameName: '' },
      { ...open, frameName: '_blank' },
      { ...open, frameName: `${FRAME}x` },
      { ...open, features: 'width=100,nodeIntegration=yes' }
    ]) {
      expect(floatingDragRowOpenResponse(main, other)).toBeNull()
    }
    expect(floatingDragRowOpenResponse(appWindow('dashboard').contents, open)).toBeNull()
  })

  it('places at the real cursor, listens only to its own window, and hides on request', () => {
    const source = appWindow('main')
    const other = appWindow('workspace')
    const { window, state } = rowWindow()
    adoptFloatingDragRow(source.contents, window, FRAME)
    say(other.contents, PLACE)
    expect(state).toEqual({ destroyed: false, visible: false, bounds: null })

    say(source.contents, PLACE)
    expect(state.visible).toBe(true)
    expect(state.bounds).toEqual({ x: 1400, y: -760, width: 336, height: 166 })
    expect(source.sent).toEqual([{ type: 'shown', drag: 7 }])
    expect(row?.view.isShownFor(source.id)).toBe(true)

    // Let go: it belongs where it was dropped, not where the cursor went next.
    say(source.contents, { ...PLACE, pointer: { x: 500, y: 300 }, released: true })
    expect(state.bounds).toEqual({ x: 400, y: 240, width: 336, height: 166 })

    say(source.contents, { type: 'hide', drag: 7 })
    expect(state.visible).toBe(false)
    expect(row?.view.isShownFor(source.id)).toBe(false)
  })

  it('never outlives its page: crash, close, reload, a newer row, silence, sleep, lock, or a display change', () => {
    const endings: ((source: ReturnType<typeof appWindow>) => void)[] = [
      (source) => source.emitter.emit('render-process-gone'),
      (source) => source.close(),
      (source) =>
        source.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
      (source) => adoptFloatingDragRow(source.contents, rowWindow().window, FRAME),
      () => vi.advanceTimersByTime(5000),
      () => power.emit('suspend'),
      () => power.emit('lock-screen'),
      () => screen.emit('display-added'),
      () => screen.emit('display-removed')
    ]
    for (const end of endings) {
      const source = appWindow('main')
      const { window, state } = rowWindow()
      adoptFloatingDragRow(source.contents, window, FRAME)
      say(source.contents, PLACE)
      end(source)
      expect(state.destroyed).toBe(true)
      expect(row?.view.isShownFor(source.id)).toBe(false)
    }
  })

  it('tells the page when its window is gone, and ignores what an earlier drag still says', () => {
    const source = appWindow('main')
    const first = rowWindow()
    adoptFloatingDragRow(source.contents, first.window, FRAME)
    say(source.contents, PLACE)
    power.emit('suspend')
    expect(source.sent.at(-1)).toEqual({ type: 'closed', drag: 7 })

    const next = rowWindow()
    adoptFloatingDragRow(source.contents, next.window, floatingDragRowFrameName(8))
    say(source.contents, PLACE)
    expect(next.state).toEqual({ destroyed: false, visible: false, bounds: null })
  })

  it('sets up nothing where it is off', () => {
    row?.dispose()
    ipc.handlers.clear()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const main = appWindow('main')
    installPrivilegedWindowNavigationPolicy(main.contents)
    expect(installFloatingDragRow()).toBeNull()
    expect(ipc.handlers.size).toBe(0)
    expect(main.emitter.listenerCount('did-create-window')).toBe(0)
    const open = { url: 'about:blank', frameName: FRAME, features: '' }
    expect(floatingDragRowOpenResponse(main.contents, open)).toBeNull()
  })

  it('survives being told twice about the same new window', () => {
    const source = appWindow('workspace')
    // Windows after the first once had this policy installed twice, and the second call closed the row it was given.
    installPrivilegedWindowNavigationPolicy(source.contents)
    installPrivilegedWindowNavigationPolicy(source.contents)
    const { window, state } = rowWindow()
    source.emitter.emit('did-create-window', window, { frameName: FRAME })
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
      adoptFloatingDragRow(source.contents, window, FRAME)
      say(source.contents, PLACE)
      expect(logged, method).toHaveBeenCalledOnce()
      expect(state.destroyed, method).toBe(true)
      expect(row?.view.isShownFor(source.id)).toBe(false)
    }

    for (const bad of [
      { ...PLACE, width: 0 },
      { ...PLACE, height: 100_000 },
      { ...PLACE, grabX: Number.NaN },
      { ...PLACE, pointer: null },
      { type: 'close', drag: 7 },
      null
    ]) {
      const source = appWindow('main')
      const { window, state } = rowWindow()
      adoptFloatingDragRow(source.contents, window, FRAME)
      say(source.contents, bad)
      expect(state).toEqual({ destroyed: true, visible: false, bounds: null })
    }

    const source = appWindow('main')
    adoptFloatingDragRow(source.contents, rowWindow().window, FRAME)
    say(source.contents, PLACE)
    Object.assign(source.emitter, { send: fail })
    vi.advanceTimersByTime(1000)
    expect(row?.view.isShownFor(source.id)).toBe(false)

    const gone = rowWindow()
    gone.window.destroy()
    adoptFloatingDragRow(source.contents, gone.window, FRAME)
    vi.restoreAllMocks()
  })

  it('stays for a pointer held still, as long as the page answers', () => {
    const source = appWindow('main')
    const { window, state } = rowWindow()
    adoptFloatingDragRow(source.contents, window, FRAME)
    say(source.contents, PLACE)
    for (let second = 0; second < 60; second += 1) {
      vi.advanceTimersByTime(1000)
      expect(source.sent.at(-1)).toEqual({ type: 'ping', drag: 7 })
      say(source.contents, { type: 'alive', drag: 7 })
    }
    expect(state.destroyed).toBe(false)
  })
})
