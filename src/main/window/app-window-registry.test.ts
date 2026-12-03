import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'

const electron = vi.hoisted((): { focused: unknown } => ({ focused: null }))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => electron.focused }
}))

import {
  focusedWindow,
  mainWindow,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  senderIs,
  windowOfSender,
  type AppWindowKind
} from './app-window-registry'
import { isTrustedMainRendererSender } from '../ipc/renderer-requests/main-renderer-sender-trust'

let nextWebContentsId = 1

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  type: ReturnType<WebContents['getType']> = 'window'
  isDestroyed = (): boolean => this.destroyed
  getType = (): ReturnType<WebContents['getType']> => this.type
  url = 'file:///orca/index.html'
  getURL = (): string => this.url
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  isDestroyed = (): boolean => this.destroyed
  close(): void {
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function open(kind: AppWindowKind): FakeWindow {
  const window = new FakeWindow()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only the members FakeWindow implements
  registerAppWindow(window as unknown as BrowserWindow, { kind, restore: 'none' })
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
    expect(windowOfSender(new FakeWebContents())).toBeNull()

    electron.focused = dashboard
    expect(focusedWindow()?.kind).toBe('dashboard')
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
    oldMain.close()
    expect(mainWindow()).toBe(newMain)
    newMain.close()
    expect(mainWindow()).toBeNull()
  })

  it('grants full trust only to full windows, never to companions, guests or closed windows', () => {
    const main = open('main')
    const workspace = open('workspace')
    const dashboard = open('dashboard')
    const guest = new FakeWebContents()
    guest.type = 'webview'

    expect(isTrustedMainRendererSender(main.webContents)).toBe(true)
    expect(isTrustedMainRendererSender(workspace.webContents)).toBe(true)
    expect(isTrustedMainRendererSender(dashboard.webContents)).toBe(false)
    expect(isTrustedMainRendererSender(guest)).toBe(false)

    main.close()
    workspace.close()
    // Packaged builds trust nothing once no full window is registered.
    expect(isTrustedMainRendererSender(main.webContents)).toBe(false)
    expect(isTrustedMainRendererSender(dashboard.webContents)).toBe(false)
  })

  it('never lets the dev-origin fallback trust a registered companion', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
    const dashboard = open('dashboard')
    dashboard.webContents.url = 'http://localhost:5173/popout.html'
    const unregistered = new FakeWebContents()
    unregistered.url = 'http://localhost:5173/index.html'

    expect(isTrustedMainRendererSender(dashboard.webContents)).toBe(false)
    expect(isTrustedMainRendererSender(unregistered)).toBe(true)
  })
})
