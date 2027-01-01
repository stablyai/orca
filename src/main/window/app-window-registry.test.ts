import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'

const electron = vi.hoisted((): { focused: unknown } => ({ focused: null }))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => electron.focused }
}))

import {
  focusedWindow,
  isFullTrustWindowSender,
  registerAppWindow,
  resetAppWindowRegistryForTests,
  senderIs,
  windowOfSender,
  type AppWindowKind
} from './app-window-registry'
import {
  isFullTrustRendererSender,
  isRegisteredAppWindowSender
} from '../ipc/renderer-requests/main-renderer-sender-trust'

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
    expect(isRegisteredAppWindowSender(dashboard.webContents)).toBe(true)
    expect(isRegisteredAppWindowSender(guest)).toBe(false)
    expect(isRegisteredAppWindowSender(new FakeWebContents())).toBe(false)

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
})
