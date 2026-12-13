import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIT_RENDERER_ACK_TIMEOUT_MS } from '../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'

const mocks = await vi.hoisted(async () => {
  const { EventEmitter: EE } = await import('node:events')
  const fakeWindows: FakeWindow[] = []
  return {
    app: Object.assign(new EE(), { quit: vi.fn() }),
    ipcMain: Object.assign(new EE(), { handle: vi.fn(), removeHandler: vi.fn() }),
    fakeWindows,
    appWindowList: {
      freezeAndFlushForQuit: vi.fn(),
      resumeAfterQuitAborted: vi.fn(),
      ui: { get: () => undefined, seed: () => {} }
    },
    windowOwnership: {
      freezeForQuit: vi.fn(),
      resumeAfterQuitAborted: vi.fn(),
      handleWindowClosing: vi.fn(async () => true)
    },
    store: {
      markQuitPending: vi.fn(),
      resumeAfterQuitAborted: vi.fn()
    },
    expectedRendererReload: {
      clear: vi.fn(),
      mark: vi.fn(),
      matches: vi.fn(() => false)
    }
  }
})

class FakeWebContents extends EventEmitter {
  static nextId = 10
  readonly id = FakeWebContents.nextId++
  destroyed = false
  crashed = false
  sent: { channel: string; payload: unknown }[] = []
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => this.crashed
  send = (channel: string, payload?: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  destroyCalls = 0
  closeCalls = 0
  isDestroyed = (): boolean => this.destroyed
  getNormalBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  getBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  close = (): void => {
    if (this.destroyed) {
      return
    }
    this.closeCalls += 1
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    this.emit('close', event)
    if (!event.defaultPrevented && !this.destroyed) {
      this.destroyed = true
      this.webContents.destroyed = true
      this.emit('closed')
    }
  }
  destroy = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyCalls += 1
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
  }
}

function asBrowserWindow(win: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset on FakeWindow
  return win as unknown as BrowserWindow
}

vi.mock('electron', () => ({
  app: mocks.app,
  ipcMain: mocks.ipcMain,
  Menu: {},
  Notification: class {}
}))

vi.mock('../../startup/main-process-state', () => ({
  mainProcessState: {
    isQuitting: false,
    isServeMode: false,
    hasOpenedMainWindow: true,
    expectedRendererReload: mocks.expectedRendererReload,
    store: mocks.store,
    core: {
      runtime: {
        windowOwnership: mocks.windowOwnership
      }
    }
  }
}))

vi.mock('../../startup/cloud-startup/cloud-lifecycle', () => ({
  fenceMainProcessCloudOnQuit: vi.fn()
}))
vi.mock('../../core-desktop/desktop-core-quit-fence', () => ({
  fenceDesktopCore: vi.fn()
}))
vi.mock('../../browser/guest-lifecycle/manager/browser-manager', () => ({ browserManager: {} }))
vi.mock('../../ipc/browser/desktop-browser-bridge-reconcile', () => ({
  disposeDesktopBrowserBridgeControl: vi.fn()
}))
vi.mock('../../tray/system-tray', () => ({
  destroySystemTray: vi.fn(),
  canHideToSystemTray: vi.fn(async () => false)
}))
vi.mock('../../tray/mac-menu-bar-tray', () => ({ waitForMacMenuBarRetirement: vi.fn() }))
vi.mock('../../dock/unread-badge', () => ({
  setUnreadDockBadgeCount: vi.fn(),
  disposeUnreadDockBadge: vi.fn()
}))
vi.mock('../../macos-permissions/macos-tcc-prompt-notice', () => ({
  stopTccPromptNotice: vi.fn()
}))
vi.mock('../../startup/configure-process', () => ({ isDevParentShutdownRequested: () => false }))
vi.mock('../../updater/updater-service-slot', () => ({
  applyTeamPolicyBeforeQuit: vi.fn(),
  isQuittingForUpdate: () => false,
  isNativeUpdateInstallUnderWay: () => false
}))
vi.mock('../../updater/updater-lifecycle-diagnostics', () => ({
  recordUpdaterLifecycle: vi.fn()
}))
vi.mock('../../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))
vi.mock('../app-window-factory', () => ({
  openAppWindow: () => {
    const win = new FakeWindow()
    mocks.fakeWindows.push(win)
    return asBrowserWindow(win)
  }
}))
vi.mock('../app-window-registry', () => ({
  appWindowByKey: () => null,
  focusedFullWindow: () => null
}))
vi.mock('../window-list/app-window-list-coordinator', () => ({
  appWindowList: mocks.appWindowList
}))

import { mainProcessState } from '../../startup/main-process-state'
import {
  abortMainProcessQuit,
  installMainProcessQuitHandlers
} from '../../startup/quit/main-process-quit'
import { installMainWindowCloseLifecycle } from '../main-window/main-window-close-lifecycle'
import { createSecondaryFullWindowOpener } from './secondary-full-window-opener'

function latestCloseRequest(win: FakeWindow): { isQuitting: boolean; requestId: number } {
  const requests = win.webContents.sent.filter((msg) => msg.channel === 'window:close-requested')
  expect(requests.length).toBeGreaterThan(0)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified channel payload
  return requests.at(-1)!.payload as { isQuitting: boolean; requestId: number }
}

function triggerBeforeQuit(): void {
  mocks.app.emit('before-quit', { defaultPrevented: false })
}

describe('secondary full window quit and cancel lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.app.removeAllListeners()
    mocks.ipcMain.removeAllListeners()
    mocks.fakeWindows.length = 0
    mainProcessState.isQuitting = false
    installMainProcessQuitHandlers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const win of mocks.fakeWindows) {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
    mocks.app.removeAllListeners()
    mocks.ipcMain.removeAllListeners()
  })

  function openSecondary(windowKey = 'win-sec-1'): FakeWindow {
    const open = createSecondaryFullWindowOpener({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opener only accesses windowOwnership
      runtime: { windowOwnership: mocks.windowOwnership } as never,
      nativeSettings: null,
      isQuitting: () => mainProcessState.isQuitting,
      onQuitAborted: abortMainProcessQuit,
      bypassCloseKeys: new Set<string>()
    })
    open({
      kind: 'workspace',
      windowKey,
      title: 'Workspace',
      showOnReady: false
    })
    return mocks.fakeWindows.at(-1)!
  }

  it('prompts on Quit with main closed, restores all state on Cancel, and allows a second Quit to confirm', () => {
    const sec = openSecondary()

    // First Quit
    triggerBeforeQuit()
    expect(mainProcessState.isQuitting).toBe(true)
    expect(mocks.appWindowList.freezeAndFlushForQuit).toHaveBeenCalledTimes(1)
    expect(mocks.windowOwnership.freezeForQuit).toHaveBeenCalledTimes(1)
    expect(mocks.store.markQuitPending).toHaveBeenCalledTimes(1)

    sec.close()
    expect(sec.isDestroyed()).toBe(false)
    expect(mocks.windowOwnership.handleWindowClosing).not.toHaveBeenCalled()
    const firstReq = latestCloseRequest(sec)
    expect(firstReq).toEqual({ isQuitting: true, requestId: 1 })

    // Stale cancel before ack is ignored
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec.webContents })
    expect(mainProcessState.isQuitting).toBe(true)

    // Ack then Cancel restores all quit-frozen subsystems
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec.webContents },
      firstReq.requestId
    )
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec.webContents })

    expect(mainProcessState.isQuitting).toBe(false)
    expect(mocks.expectedRendererReload.clear).toHaveBeenCalledTimes(1)
    expect(mocks.appWindowList.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(mocks.windowOwnership.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(mocks.store.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(sec.isDestroyed()).toBe(false)

    // Second Quit prompts again, and Confirm closes the window and disposes listeners
    triggerBeforeQuit()
    expect(mainProcessState.isQuitting).toBe(true)
    sec.close()
    expect(sec.isDestroyed()).toBe(false)
    const secondReq = latestCloseRequest(sec)
    expect(secondReq).toEqual({ isQuitting: true, requestId: 2 })

    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec.webContents },
      secondReq.requestId
    )
    mocks.ipcMain.emit('window:confirm-close', { sender: sec.webContents })

    expect(sec.isDestroyed()).toBe(true)
    expect(mocks.ipcMain.listenerCount('window:confirm-close')).toBe(0)
    expect(mocks.ipcMain.listenerCount('window:close-cancelled')).toBe(0)
    expect(mocks.ipcMain.listenerCount('window:close-request-received')).toBe(0)
  })

  it('restores quit state when main confirms and closes first while secondary cancels', () => {
    const mainWin = new FakeWindow()
    mocks.fakeWindows.push(mainWin)
    const mainLifecycle = installMainWindowCloseLifecycle({
      mainWindow: asBrowserWindow(mainWin),
      rendererWebContentsId: mainWin.webContents.id,
      nativeSettings: null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close lifecycle only calls isRendererProcessGone
      focus: { isRendererProcessGone: () => false } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close lifecycle only calls bounds hooks
      state: { freezeBoundsOnQuit: vi.fn(), resumeBoundsPersistence: vi.fn() } as never,
      opts: {
        getIsQuitting: () => mainProcessState.isQuitting,
        onQuitAborted: abortMainProcessQuit
      }
    })
    mainWin.once('closed', () => mainLifecycle.dispose())

    const sec = openSecondary()

    triggerBeforeQuit()
    mainWin.close()
    sec.close()

    // Main is clean -> confirms and closes/disposes while secondary stays open on its prompt
    const mainReq = latestCloseRequest(mainWin)
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: mainWin.webContents },
      mainReq.requestId
    )
    mocks.ipcMain.emit('window:confirm-close', { sender: mainWin.webContents })
    expect(mainWin.isDestroyed()).toBe(true)
    expect(sec.isDestroyed()).toBe(false)
    expect(mainProcessState.isQuitting).toBe(true)

    // Secondary cancels -> abortMainProcessQuit still runs even though main is already closed
    const secReq = latestCloseRequest(sec)
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec.webContents },
      secReq.requestId
    )
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec.webContents })

    expect(mainProcessState.isQuitting).toBe(false)
    expect(mocks.appWindowList.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(mocks.windowOwnership.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(mocks.store.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)

    // Subsequent Quit still works on the remaining secondary window
    triggerBeforeQuit()
    sec.close()
    expect(latestCloseRequest(sec).requestId).toBe(2)
    mocks.ipcMain.emit('window:confirm-close', { sender: sec.webContents })
    expect(sec.isDestroyed()).toBe(true)
  })

  it('aborts quit and notifies renderer on secondary will-prevent-unload', () => {
    const sec = openSecondary()
    triggerBeforeQuit()

    sec.webContents.emit('will-prevent-unload')

    expect(mainProcessState.isQuitting).toBe(false)
    expect(mocks.appWindowList.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(mocks.windowOwnership.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(mocks.store.resumeAfterQuitAborted).toHaveBeenCalledTimes(1)
    expect(sec.webContents.sent.some((msg) => msg.channel === 'window:unload-prevented')).toBe(true)
  })

  it('ignores late confirm-close after another window already aborted quit', () => {
    const sec1 = openSecondary('win-sec-1')
    const sec2 = openSecondary('win-sec-2')

    triggerBeforeQuit()
    sec1.close()
    sec2.close()

    const req1 = latestCloseRequest(sec1)
    const req2 = latestCloseRequest(sec2)
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec1.webContents },
      req1.requestId
    )
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec2.webContents },
      req2.requestId
    )

    // sec1 cancels the quit
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec1.webContents })
    expect(mainProcessState.isQuitting).toBe(false)

    // sec2 sends confirm-close from its stale quit dialog -> must not close sec2 now that quit is aborted
    mocks.ipcMain.emit('window:confirm-close', { sender: sec2.webContents })
    expect(sec2.isDestroyed()).toBe(false)
  })

  it('destroys an unresponsive secondary window if it never acknowledges quit, and destroys on crash during quit', () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const frozen = openSecondary('win-frozen')
      triggerBeforeQuit()
      frozen.close()
      expect(frozen.isDestroyed()).toBe(false)

      vi.advanceTimersByTime(QUIT_RENDERER_ACK_TIMEOUT_MS)
      expect(frozen.isDestroyed()).toBe(true)
      expect(frozen.destroyCalls).toBe(1)

      const crashed = openSecondary('win-crashed')
      crashed.close()
      expect(crashed.isDestroyed()).toBe(false)
      crashed.webContents.emit('render-process-gone')
      expect(crashed.isDestroyed()).toBe(true)
      expect(crashed.destroyCalls).toBe(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('does not destroy secondary window if quit was aborted before ack timeout fires', () => {
    vi.useFakeTimers()
    const sec = openSecondary('win-aborted-before-timeout')
    triggerBeforeQuit()
    sec.close()
    abortMainProcessQuit()

    vi.advanceTimersByTime(QUIT_RENDERER_ACK_TIMEOUT_MS)
    expect(sec.isDestroyed()).toBe(false)
  })
})
