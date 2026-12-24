import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents } from 'electron'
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
    },
    updaterFlags: {
      nativeUpdateInstallUnderWay: false
    },
    systemSessionEnding: {
      value: false
    }
  }
})

class FakeWebContents extends EventEmitter {
  static nextId = 10
  readonly id = FakeWebContents.nextId++
  destroyed = false
  crashed = false
  sent: { channel: string; payload: unknown }[] = []
  frameSent: { channel: string; args: unknown[] }[] = []
  reloadCalls = 0
  readonly mainFrame = {
    send: (channel: string, ...args: unknown[]): void => {
      this.frameSent.push({ channel, args })
    }
  }
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => this.crashed
  reload = (): void => {
    this.reloadCalls += 1
  }
  reloadIgnoringCache = (): void => {
    this.reloadCalls += 1
  }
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

function asWebContents(wc: FakeWebContents): WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the WebContents subset on FakeWebContents
  return wc as unknown as WebContents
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
  isQuittingForUpdate: () => mocks.updaterFlags.nativeUpdateInstallUnderWay,
  isNativeUpdateInstallUnderWay: () => mocks.updaterFlags.nativeUpdateInstallUnderWay
}))
vi.mock('../../crash-reporting/process-exits/expected-teardown-state', () => ({
  isSystemSessionEnding: () => mocks.systemSessionEnding.value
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
import { markUserQuitWindowClose } from '../main-window/user-quit-window-close'
import { quitAttemptCoordinator } from '../quit-attempt-coordinator'
import {
  getWindowCloseInFlight,
  installNativeUnloadCoordinator,
  reloadWithRendererCheckpoint
} from '../renderer-relays/native-unload-coordinator'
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
    mocks.updaterFlags.nativeUpdateInstallUnderWay = false
    mocks.systemSessionEnding.value = false
    mainProcessState.isQuitting = false
    quitAttemptCoordinator.resetForTests()
    installMainProcessQuitHandlers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const win of mocks.fakeWindows) {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
    quitAttemptCoordinator.resetForTests()
    mocks.app.removeAllListeners()
    mocks.ipcMain.removeAllListeners()
  })

  function openMain(): {
    mainWin: FakeWindow
    freezeBoundsOnQuit: ReturnType<typeof vi.fn>
    resumeBoundsPersistence: ReturnType<typeof vi.fn>
  } {
    const mainWin = new FakeWindow()
    mocks.fakeWindows.push(mainWin)
    const freezeBoundsOnQuit = vi.fn()
    const resumeBoundsPersistence = vi.fn()
    const lifecycle = installMainWindowCloseLifecycle({
      mainWindow: asBrowserWindow(mainWin),
      rendererWebContentsId: mainWin.webContents.id,
      nativeSettings: null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close lifecycle only calls isRendererProcessGone
      focus: { isRendererProcessGone: () => false } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close lifecycle only calls bounds hooks
      state: { freezeBoundsOnQuit, resumeBoundsPersistence } as never,
      opts: {
        getIsQuitting: () => mainProcessState.isQuitting,
        onQuitAborted: abortMainProcessQuit
      }
    })
    mainWin.once('closed', () => lifecycle.dispose())
    return { mainWin, freezeBoundsOnQuit, resumeBoundsPersistence }
  }

  function openSecondary(windowKey = 'win-sec-1'): FakeWindow {
    const open = createSecondaryFullWindowOpener({
      handleWindowClosing: mocks.windowOwnership.handleWindowClosing,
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

  it('rejects late quit confirmations in both directions, sends window:unload-prevented, and lets the next Quit succeed', () => {
    // Direction 1: two dirty pop-outs — sec1 cancels, then sec2 finishes Save and sends confirm-close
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

    mocks.ipcMain.emit('window:close-cancelled', { sender: sec1.webContents })
    expect(mainProcessState.isQuitting).toBe(false)
    // Abort cleared in-flight close tracking on both windows so reloads are not blocked.
    expect(getWindowCloseInFlight(asWebContents(sec1.webContents))).toBeUndefined()
    expect(getWindowCloseInFlight(asWebContents(sec2.webContents))).toBeUndefined()

    // sec2 learns its prompts are void; sec1 cancelled them itself.
    const unloadPrevented = (win: FakeWindow) =>
      win.webContents.sent.filter((m) => m.channel === 'window:unload-prevented')
    expect(unloadPrevented(sec1)).toHaveLength(0)
    expect(unloadPrevented(sec2)).toHaveLength(1)

    // sec2's late confirm-close is rejected and triggers window:unload-prevented to reset its checkpoint guard.
    mocks.ipcMain.emit('window:confirm-close', { sender: sec2.webContents })
    expect(sec2.isDestroyed()).toBe(false)
    expect(unloadPrevented(sec2)).toHaveLength(2)

    // Direction 2: dirty main + dirty pop-out — pop-out cancels, then main finishes Save and sends confirm-close
    const { mainWin, resumeBoundsPersistence } = openMain()
    triggerBeforeQuit()
    mainWin.close()
    sec2.close()

    const mainReq = latestCloseRequest(mainWin)
    const sec2RetryReq = latestCloseRequest(sec2)
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: mainWin.webContents },
      mainReq.requestId
    )
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec2.webContents },
      sec2RetryReq.requestId
    )

    // Pop-out cancels -> main's bounds persistence resumes and its in-flight close clears.
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec2.webContents })
    expect(mainProcessState.isQuitting).toBe(false)
    expect(resumeBoundsPersistence).toHaveBeenCalledTimes(1)
    expect(getWindowCloseInFlight(asWebContents(mainWin.webContents))).toBeUndefined()
    expect(unloadPrevented(mainWin)).toHaveLength(1)

    // Main's late confirm-close from the aborted quit is rejected and sends window:unload-prevented.
    mocks.ipcMain.emit('window:confirm-close', { sender: mainWin.webContents })
    expect(mainWin.isDestroyed()).toBe(false)
    expect(unloadPrevented(mainWin)).toHaveLength(2)

    // A subsequent Quit succeeds cleanly for both main and sec2.
    triggerBeforeQuit()
    mainWin.close()
    sec2.close()
    mocks.ipcMain.emit('window:confirm-close', { sender: mainWin.webContents })
    mocks.ipcMain.emit('window:confirm-close', { sender: sec2.webContents })
    expect(mainWin.isDestroyed()).toBe(true)
    expect(sec2.isDestroyed()).toBe(true)
  })

  it('keeps ordinary non-quit close and serve-mode user quit working on main after an aborted quit', () => {
    const { mainWin } = openMain()
    const sec = openSecondary('win-sec-ordinary')

    triggerBeforeQuit()
    mainWin.close()
    sec.close()
    const secReq = latestCloseRequest(sec)
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec.webContents },
      secReq.requestId
    )
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec.webContents })
    expect(mainProcessState.isQuitting).toBe(false)

    // Ordinary close on main (not quitting) still confirms and closes cleanly.
    mainWin.close()
    const ordinaryReq = latestCloseRequest(mainWin)
    expect(ordinaryReq.isQuitting).toBe(false)
    mocks.ipcMain.emit('window:confirm-close', { sender: mainWin.webContents })
    expect(mainWin.isDestroyed()).toBe(true)

    // Serve-mode userQuitClose (isQuitting === false) still confirms and closes cleanly.
    const { mainWin: serveMain } = openMain()
    markUserQuitWindowClose(asBrowserWindow(serveMain))
    serveMain.close()
    const serveReq = latestCloseRequest(serveMain)
    expect(serveReq.isQuitting).toBe(false)
    mocks.ipcMain.emit('window:confirm-close', { sender: serveMain.webContents })
    expect(serveMain.isDestroyed()).toBe(true)
  })

  it('clears sibling and main watchdogs on abort and starts a fresh deadline on retry just before the old deadline', () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { mainWin } = openMain()
      const secA = openSecondary('win-sec-a')
      const secB = openSecondary('win-sec-b')

      // Attempt 1 at t = 0: main and secB are busy (never ack); secA acks and cancels at t = 9000ms.
      triggerBeforeQuit()
      mainWin.close()
      secA.close()
      secB.close()
      const reqA = latestCloseRequest(secA)
      mocks.ipcMain.emit(
        'window:close-request-received',
        { sender: secA.webContents },
        reqA.requestId
      )

      vi.advanceTimersByTime(QUIT_RENDERER_ACK_TIMEOUT_MS - 1_000)
      mocks.ipcMain.emit('window:close-cancelled', { sender: secA.webContents })
      expect(mainProcessState.isQuitting).toBe(false)
      expect(getWindowCloseInFlight(asWebContents(mainWin.webContents))).toBeUndefined()
      expect(getWindowCloseInFlight(asWebContents(secB.webContents))).toBeUndefined()

      // Advancing right up to 1ms before the original 10s deadline never destroys main or secB.
      vi.advanceTimersByTime(999)
      expect(mainWin.isDestroyed()).toBe(false)
      expect(secB.isDestroyed()).toBe(false)

      // Attempt 2 starts 1ms before the old 10s deadline would have fired.
      triggerBeforeQuit()
      mainWin.close()
      secB.close()

      // Passing the old 10s deadline (1ms into attempt 2) must NOT destroy either window.
      vi.advanceTimersByTime(500)
      expect(mainWin.isDestroyed()).toBe(false)
      expect(secB.isDestroyed()).toBe(false)

      // Still alive 1ms before attempt 2's fresh deadline; destroyed only once the fresh deadline expires.
      vi.advanceTimersByTime(QUIT_RENDERER_ACK_TIMEOUT_MS - 501)
      expect(mainWin.isDestroyed()).toBe(false)
      expect(secB.isDestroyed()).toBe(false)

      vi.advanceTimersByTime(1)
      expect(mainWin.isDestroyed()).toBe(true)
      expect(secB.isDestroyed()).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('does not thaw global quit state on secondary will-prevent-unload outside an active cancelable quit', () => {
    const sec = openSecondary('win-sec-gated')

    // Case 1: unrelated unload while not quitting (e.g. installer-owned freeze or Windows session-end).
    sec.webContents.emit('will-prevent-unload')
    expect(mocks.appWindowList.resumeAfterQuitAborted).not.toHaveBeenCalled()
    expect(mocks.windowOwnership.resumeAfterQuitAborted).not.toHaveBeenCalled()
    expect(mocks.store.resumeAfterQuitAborted).not.toHaveBeenCalled()
    expect(sec.webContents.sent.some((m) => m.channel === 'window:unload-prevented')).toBe(true)

    // Case 2: committed native update install (before-quit fires with isNativeUpdateInstallUnderWay === true).
    mocks.updaterFlags.nativeUpdateInstallUnderWay = true
    triggerBeforeQuit()
    expect(mainProcessState.isQuitting).toBe(true)
    sec.webContents.emit('will-prevent-unload')
    expect(mainProcessState.isQuitting).toBe(true)
    expect(mocks.appWindowList.resumeAfterQuitAborted).not.toHaveBeenCalled()
    expect(mocks.windowOwnership.resumeAfterQuitAborted).not.toHaveBeenCalled()
    expect(mocks.store.resumeAfterQuitAborted).not.toHaveBeenCalled()

    // Case 3: Windows system session end (non-cancelable shutdown).
    mocks.updaterFlags.nativeUpdateInstallUnderWay = false
    mocks.systemSessionEnding.value = true
    mainProcessState.isQuitting = false
    triggerBeforeQuit()
    sec.webContents.emit('will-prevent-unload')
    expect(mainProcessState.isQuitting).toBe(true)
    expect(mocks.appWindowList.resumeAfterQuitAborted).not.toHaveBeenCalled()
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

  it('invalidates in-flight preparation callbacks on abort and does not block reload after abort', async () => {
    const { mainWin } = openMain()
    installNativeUnloadCoordinator(asBrowserWindow(mainWin))
    const sec = openSecondary('win-sec-prep')

    // Start a reload preparation on main before Quit arrives.
    const firstReload = reloadWithRendererCheckpoint(asWebContents(mainWin.webContents))
    const prepSend = mainWin.webContents.frameSent.find(
      (m) => m.channel === 'app:prepare-native-unload'
    )
    expect(prepSend).toBeDefined()
    const prepRequestId = prepSend!.args[0]

    // Quit attempt 1 starts while main's reload preparation is pending; sec cancels before prep finishes.
    triggerBeforeQuit()
    mainWin.close()
    sec.close()
    const secReq = latestCloseRequest(sec)
    mocks.ipcMain.emit(
      'window:close-request-received',
      { sender: sec.webContents },
      secReq.requestId
    )
    mocks.ipcMain.emit('window:close-cancelled', { sender: sec.webContents })
    expect(mainProcessState.isQuitting).toBe(false)

    // Preparation finishes after abort -> stale quit callback must NOT send window:close-requested.
    mocks.ipcMain.emit(
      'app:native-unload-prepared',
      { sender: mainWin.webContents, senderFrame: mainWin.webContents.mainFrame },
      { requestId: prepRequestId, ok: true }
    )
    await firstReload
    await Promise.resolve()
    expect(
      mainWin.webContents.sent.filter((m) => m.channel === 'window:close-requested')
    ).toHaveLength(0)

    // A new reload after abort is NOT blocked by stale close-in-flight tracking.
    const secondReload = reloadWithRendererCheckpoint(asWebContents(mainWin.webContents))
    const secondPrep = mainWin.webContents.frameSent.findLast(
      (m) => m.channel === 'app:prepare-native-unload'
    )
    expect(secondPrep).toBeDefined()
    mocks.ipcMain.emit(
      'app:native-unload-prepared',
      { sender: mainWin.webContents, senderFrame: mainWin.webContents.mainFrame },
      { requestId: secondPrep!.args[0], ok: true }
    )
    await secondReload
    expect(mainWin.webContents.reloadCalls).toBe(1)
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
