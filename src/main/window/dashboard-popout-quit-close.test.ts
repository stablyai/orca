import type { EventEmitter } from 'node:events'
import { app } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeDashboardPopout, createOrFocusDashboardPopout } from './dashboard-popout-window'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebContents extends EventEmitter {
    session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
    setZoomLevel = vi.fn()
    setWindowOpenHandler = vi.fn()
    getURL = (): string => ''
    isDestroyed = (): boolean => false
    send = vi.fn()
  }
  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents()
    destroyed = false
    isDestroyed = (): boolean => this.destroyed
    loadFile = vi.fn(async () => {})
    loadURL = vi.fn(async () => {})
    setTitle = vi.fn()
    // Electron emits a cancellable 'close' and destroys the window unless a listener prevents it.
    close(): void {
      const event = cancellableEvent()
      this.emit('close', event)
      if (!event.defaultPrevented) {
        this.destroyed = true
        this.emit('closed')
      }
    }
  }
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true }),
    BrowserWindow: FakeBrowserWindow,
    nativeTheme: { shouldUseDarkColors: false }
  }
})

function cancellableEvent(): { defaultPrevented: boolean; preventDefault(): void } {
  return {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
}

const quitApp = app as unknown as EventEmitter

function startQuit(): void {
  quitApp.emit('before-quit', cancellableEvent())
}

describe('dashboard popout during quit', () => {
  afterEach(() => {
    closeDashboardPopout()
    quitApp.removeAllListeners()
  })

  it('stays open through a quit the main window cancels, then closes normally', () => {
    const popout = createOrFocusDashboardPopout(null)
    startQuit()
    // app.quit() closes every window; the main window's renderer has not answered yet.
    popout.close()
    expect(popout.isDestroyed()).toBe(false)
    // The user cancelled the quit, later closes the popout by hand.
    popout.close()
    expect(popout.isDestroyed()).toBe(true)
  })

  it('closes with the main window once the quit is confirmed', () => {
    const popout = createOrFocusDashboardPopout(null)
    startQuit()
    closeDashboardPopout()
    expect(popout.isDestroyed()).toBe(true)
  })

  it('closes at once when another listener vetoed the quit', () => {
    const popout = createOrFocusDashboardPopout(null)
    quitApp.prependListener('before-quit', (event: { preventDefault(): void }) =>
      event.preventDefault()
    )
    startQuit()
    popout.close()
    expect(popout.isDestroyed()).toBe(true)
  })
})
