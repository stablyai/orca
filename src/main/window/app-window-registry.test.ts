import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'

const electron = vi.hoisted((): { focused: unknown } => ({ focused: null }))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => electron.focused }
}))

import {
  appWindowByKey,
  appWindows,
  assertAppWindowKeyAvailable,
  focusedFullWindow,
  focusedWindow,
  fullAppWindows,
  isAppWindowRendererCrashed,
  isFullTrustWindowSender,
  mainWindow,
  mainWindowWebContents,
  onAppWindowsChanged,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  senderIs,
  windowOfSender,
  type AppWindowKind,
  type AppWindowsChangeEvent
} from './app-window-registry'
import { isFullTrustRendererSender } from '../ipc/renderer-requests/main-renderer-sender-trust'

let nextWebContentsId = 1

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  crashed = false
  type: ReturnType<WebContents['getType']> = 'window'
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => this.crashed
  getType = (): ReturnType<WebContents['getType']> => this.type
  url = 'file:///orca/index.html'
  getURL = (): string => this.url
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  focus(): void {
    this.focused = true
    electron.focused = this
    this.emit('focus')
  }
  close(): void {
    this.destroyed = true
    this.focused = false
    if (electron.focused === this) {
      electron.focused = null
    }
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function open(kind: AppWindowKind, windowKey?: string): FakeWindow {
  const window = new FakeWindow()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only the members FakeWindow implements
  registerAppWindow(window as unknown as BrowserWindow, { kind, restore: 'none', windowKey })
  return window
}

describe('app window registry', () => {
  beforeEach(() => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    resetAppWindowRegistryForTests()
    electron.focused = null
  })
  afterEach(() => vi.unstubAllEnvs())

  it('resolves senders to their window kind and trust', () => {
    const main = open('main')
    const dashboard = open('dashboard')
    const workspace = open('workspace')

    expect(windowOfSender(main.webContents)).toMatchObject({ kind: 'main', trust: 'full' })
    expect(windowOfSender(dashboard.webContents)).toMatchObject({
      kind: 'dashboard',
      trust: 'companion',
      windowKey: 'dashboard'
    })
    expect(windowOfSender(workspace.webContents)?.windowKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(senderIs(dashboard.webContents, 'dashboard')).toBe(true)
    expect(senderIs(main.webContents, 'dashboard')).toBe(false)
    expect(isFullTrustWindowSender(main.webContents)).toBe(true)
    expect(isFullTrustWindowSender(workspace.webContents)).toBe(true)
    expect(isFullTrustWindowSender(dashboard.webContents)).toBe(false)
    expect(windowOfSender(new FakeWebContents())).toBeNull()

    electron.focused = dashboard
    expect(focusedWindow()?.kind).toBe('dashboard')
  })

  it('looks up windows by windowKey, lists full windows, and emits register/unregister events once', () => {
    const events: AppWindowsChangeEvent[] = []
    const unsubscribe = onAppWindowsChanged((event) => events.push(event))

    const main = open('main')
    const workspace = open('workspace', 'ws-key-1')
    const dashboard = open('dashboard')

    expect(appWindowByKey('main')?.window).toBe(main)
    expect(appWindowByKey('ws-key-1')?.window).toBe(workspace)
    expect(appWindowByKey('dashboard')?.window).toBe(dashboard)
    expect(appWindowByKey('missing')).toBeNull()
    expect(mainWindowWebContents()).toBe(main.webContents)

    expect(appWindows().map((entry) => entry.windowKey)).toEqual(['main', 'ws-key-1', 'dashboard'])
    expect(fullAppWindows().map((entry) => entry.windowKey)).toEqual(['main', 'ws-key-1'])

    // close() emits both 'closed' and 'destroyed'; unregister must fire exactly once.
    workspace.close()
    expect(appWindowByKey('ws-key-1')).toBeNull()
    expect(fullAppWindows().map((entry) => entry.windowKey)).toEqual(['main'])

    unsubscribe()
    dashboard.close()

    expect(events.map((event) => `${event.type}:${event.entry.windowKey}`)).toEqual([
      'registered:main',
      'registered:ws-key-1',
      'registered:dashboard',
      'unregistered:ws-key-1'
    ])
  })

  it('tracks the most-recently-focused full window across companion focus and inactivity', () => {
    const main = open('main')
    const workspace = open('workspace', 'ws-2')
    const dashboard = open('dashboard')

    // Default falls back to main when nothing has been focused yet.
    expect(focusedFullWindow()?.window).toBe(main)

    workspace.focus()
    expect(focusedFullWindow()?.window).toBe(workspace)

    // Focusing a companion or losing OS focus keeps the last-focused full window.
    electron.focused = dashboard
    expect(focusedWindow()?.window).toBe(dashboard)
    expect(focusedFullWindow()?.window).toBe(workspace)

    electron.focused = null
    expect(focusedFullWindow()?.window).toBe(workspace)

    // Closing the last-focused full window falls back to main.
    workspace.close()
    expect(focusedFullWindow()?.window).toBe(main)

    // Closing main while another full window stays open falls back to that full window.
    const project = open('project', 'proj-1')
    main.close()
    expect(focusedFullWindow()?.window).toBe(project)
  })

  it('unregisters on close and on renderer teardown, but keeps a crashed renderer for reload', () => {
    const space = open('space')
    space.webContents.emit('render-process-gone')
    expect(senderIs(space.webContents, 'space')).toBe(true)

    space.close()
    expect(windowOfSender(space.webContents)).toBeNull()

    const dashboard = open('dashboard')
    dashboard.webContents.destroyed = true
    dashboard.webContents.emit('destroyed')
    dashboard.webContents.destroyed = false
    expect(windowOfSender(dashboard.webContents)).toBeNull()
  })

  it('keeps a replacement main window when the old one finishes closing', () => {
    const oldMain = open('main')
    const newMain = open('main')
    expect(mainWindow()).toBe(newMain)
    expect(appWindowByKey('main')?.window).toBe(newMain)
    oldMain.close()
    expect(mainWindow()).toBe(newMain)
    expect(appWindowByKey('main')?.window).toBe(newMain)
    newMain.close()
    expect(mainWindow()).toBeNull()
    expect(appWindowByKey('main')).toBeNull()
  })

  it('grants full trust only to full windows, never to companions, guests or closed windows', () => {
    const main = open('main')
    const workspace = open('workspace')
    const dashboard = open('dashboard')
    const guest = new FakeWebContents()
    guest.type = 'webview'

    expect(isFullTrustRendererSender(main.webContents)).toBe(true)
    expect(isFullTrustRendererSender(workspace.webContents)).toBe(true)
    expect(isFullTrustRendererSender(dashboard.webContents)).toBe(false)
    expect(isFullTrustRendererSender(guest)).toBe(false)

    main.close()
    workspace.close()
    // Packaged builds trust nothing once no full window is registered.
    expect(isFullTrustRendererSender(main.webContents)).toBe(false)
    expect(isFullTrustRendererSender(dashboard.webContents)).toBe(false)
  })

  it('never lets the dev-origin fallback trust a registered companion', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
    const dashboard = open('dashboard')
    dashboard.webContents.url = 'http://localhost:5173/popout.html'
    const unregistered = new FakeWebContents()
    unregistered.url = 'http://localhost:5173/index.html'

    expect(isFullTrustRendererSender(dashboard.webContents)).toBe(false)
    expect(isFullTrustRendererSender(unregistered)).toBe(true)
  })

  it('rejects duplicate or empty window keys and isolates throwing change listeners', () => {
    const main = open('main')
    const project = open('project', 'proj-key-1')

    expect(() => assertAppWindowKeyAvailable('project', 'proj-key-1')).toThrow(
      'App window key "proj-key-1" is already registered'
    )
    expect(() => assertAppWindowKeyAvailable('project', '   ')).toThrow(
      'App window key must be non-empty'
    )
    expect(() => open('project', 'proj-key-1')).toThrow(
      'App window key "proj-key-1" is already registered'
    )
    expect(() => open('workspace', 'main')).toThrow('App window key "main" is already registered')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unsubscribeThrowing = onAppWindowsChanged(() => {
      throw new Error('listener boom')
    })
    const afterThrow: string[] = []
    const unsubscribeAfter = onAppWindowsChanged((event) =>
      afterThrow.push(`${event.type}:${event.entry.windowKey}`)
    )

    project.close()
    const reopened = open('project', 'proj-key-1')
    expect(appWindowByKey('proj-key-1')?.window).toBe(reopened)
    expect(afterThrow).toEqual(['unregistered:proj-key-1', 'registered:proj-key-1'])

    unsubscribeThrowing()
    unsubscribeAfter()
    warnSpy.mockRestore()
    main.close()
    reopened.close()
  })

  it('tracks crashed renderers via render-process-gone, did-finish-load, and isCrashed()', () => {
    const workspace = open('workspace', 'ws-crash')
    const entry = appWindowByKey('ws-crash')!
    expect(isAppWindowRendererCrashed(entry)).toBe(false)

    workspace.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    expect(isAppWindowRendererCrashed(entry)).toBe(true)

    workspace.webContents.emit('did-finish-load')
    expect(isAppWindowRendererCrashed(entry)).toBe(false)

    workspace.webContents.crashed = true
    expect(isAppWindowRendererCrashed(entry)).toBe(true)

    workspace.close()
  })
})
