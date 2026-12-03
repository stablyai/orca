import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse,
  ReopenLastClosedWindowResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  openSettingsFromSystemMenu,
  showMainWindowFromTray
} from '../../startup/main-window/main-window-actions'
import { appWindowByKey, isFullTrustWindowSender, windowOfSender } from '../app-window-registry'
import { selectWorkspace } from './workspace-selection'

const TIMED_OUT_RELEASE_TTL_MS = 10_000

type PendingRelease = {
  readonly webContentsId: number
  readonly resolve: (response: OwnershipReleaseResponse | null) => void
  readonly cleanup: () => void
}

type TimedOutRelease = {
  readonly webContentsId: number
  readonly timer: ReturnType<typeof setTimeout>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseReleaseResponse(raw: unknown): OwnershipReleaseResponse | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const transferId = raw.transferId
  if (typeof transferId !== 'string' || transferId.length === 0) {
    return null
  }
  const heldInput: Record<string, string> = {}
  const rawHeldInput = raw.heldInput
  if (isPlainObject(rawHeldInput)) {
    for (const [ptyId, text] of Object.entries(rawHeldInput)) {
      if (typeof text === 'string' && text.length > 0) {
        heldInput[ptyId] = text
      }
    }
  }
  return { transferId, heldInput }
}

export function installDesktopWindowOwnershipIpc(deps: {
  readonly runtime: OrcaRuntimeService
  readonly openMainWindow: () => BrowserWindow | Promise<BrowserWindow>
  readonly onLateHeldInput?: (ptyId: string, text: string) => void
}): {
  readonly requestWindowRelease: (
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ) => Promise<OwnershipReleaseResponse | null>
  readonly dispose: () => void
} {
  const { runtime, openMainWindow, onLateHeldInput } = deps
  const pendingReleases = new Map<string, PendingRelease>()
  const timedOutReleases = new Map<string, TimedOutRelease>()

  const rememberTimedOutRelease = (transferId: string, webContentsId: number): void => {
    const existing = timedOutReleases.get(transferId)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const expiry = setTimeout(() => {
      timedOutReleases.delete(transferId)
    }, TIMED_OUT_RELEASE_TTL_MS)
    expiry.unref?.()
    timedOutReleases.set(transferId, { webContentsId, timer: expiry })
  }

  const requestWindowRelease = (
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ): Promise<OwnershipReleaseResponse | null> => {
    const entry = appWindowByKey(windowKey)
    if (!entry) {
      return Promise.resolve(null)
    }
    return new Promise<OwnershipReleaseResponse | null>((resolve) => {
      let settled = false
      const win = entry.window
      const contents = win.webContents
      const cleanup = (): void => {
        clearTimeout(timer)
        pendingReleases.delete(request.transferId)
        win.off('closed', onGone)
        contents.off('destroyed', onGone)
        contents.off('render-process-gone', onGone)
      }
      const settle = (response: OwnershipReleaseResponse | null): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(response)
      }
      const onGone = (): void => settle(null)
      const timer = setTimeout(() => {
        // Keep transferId briefly so late replies still deliver held keys to current owners (F5).
        rememberTimedOutRelease(request.transferId, entry.webContentsId)
        settle(null)
      }, timeoutMs)
      timer.unref?.()
      pendingReleases.set(request.transferId, {
        webContentsId: entry.webContentsId,
        resolve: settle,
        cleanup
      })
      win.once('closed', onGone)
      contents.once('destroyed', onGone)
      contents.once('render-process-gone', onGone)
      try {
        contents.send('ownership:release', request)
      } catch {
        settle(null)
      }
    })
  }

  ipcMain.removeHandler('ownership:get')
  ipcMain.handle('ownership:get', (event) => {
    if (!isFullTrustWindowSender(event.sender)) {
      throw new Error('Unauthorized ownership:get sender')
    }
    return runtime.windowOwnership.claimsSnapshot()
  })

  ipcMain.removeHandler('ownership:select')
  ipcMain.handle(
    'ownership:select',
    async (
      event,
      workspace: WindowWorkspaceRef,
      options?: { focus?: boolean }
    ): Promise<{ ok: boolean }> => {
      if (!isFullTrustWindowSender(event.sender)) {
        throw new Error('Unauthorized ownership:select sender')
      }
      if (
        !isPlainObject(workspace) ||
        typeof workspace.hostId !== 'string' ||
        typeof workspace.workspaceKey !== 'string' ||
        workspace.workspaceKey.length === 0
      ) {
        return { ok: false }
      }
      const identity = workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
      const ok = await selectWorkspace(identity, {
        focus: options?.focus !== false,
        openMainWindow
      })
      return { ok }
    }
  )

  ipcMain.removeHandler('ownership:release')
  ipcMain.handle('ownership:release', async (event): Promise<{ ok: boolean }> => {
    const senderWindow = windowOfSender(event.sender)
    if (!senderWindow || senderWindow.trust !== 'full') {
      throw new Error('Unauthorized ownership:release sender')
    }
    if (senderWindow.windowKey === MAIN_WINDOW_KEY) {
      return { ok: false }
    }
    // Explicit "Move back" needs the receiving main window alive so the user isn't left windowless.
    const parentKey = runtime.windowOwnership.parentWindowKeyOfWindow(senderWindow.windowKey)
    if (parentKey === MAIN_WINDOW_KEY && !appWindowByKey(MAIN_WINDOW_KEY)) {
      try {
        await Promise.resolve(openMainWindow())
      } catch (error) {
        console.warn('[window-ownership] Failed to reopen main window before Move back:', error)
      }
    }
    await runtime.windowOwnership.release(senderWindow.windowKey)
    return { ok: true }
  })

  ipcMain.removeHandler('ownership:reopenLastClosed')
  ipcMain.handle(
    'ownership:reopenLastClosed',
    async (event): Promise<ReopenLastClosedWindowResult> => {
      if (!isFullTrustWindowSender(event.sender)) {
        throw new Error('Unauthorized ownership:reopenLastClosed sender')
      }
      return runtime.windowOwnership.reopenLastClosedWindow()
    }
  )

  ipcMain.removeHandler('ownership:openMainWindow')
  ipcMain.handle(
    'ownership:openMainWindow',
    async (event, options?: { openSettings?: boolean }): Promise<{ ok: boolean }> => {
      if (!isFullTrustWindowSender(event.sender)) {
        throw new Error('Unauthorized ownership:openMainWindow sender')
      }
      if (isPlainObject(options) && options.openSettings === true) {
        openSettingsFromSystemMenu()
        return { ok: true }
      }
      showMainWindowFromTray()
      return { ok: true }
    }
  )

  const onReleased = (event: IpcMainEvent, raw: unknown): void => {
    const response = parseReleaseResponse(raw)
    if (!response) {
      return
    }
    const pending = pendingReleases.get(response.transferId)
    if (pending) {
      if (pending.webContentsId === event.sender.id) {
        pending.resolve(response)
      }
      return
    }
    const timedOut = timedOutReleases.get(response.transferId)
    if (timedOut && timedOut.webContentsId === event.sender.id) {
      clearTimeout(timedOut.timer)
      timedOutReleases.delete(response.transferId)
      for (const [ptyId, text] of Object.entries(response.heldInput)) {
        onLateHeldInput?.(ptyId, text)
      }
    }
  }
  ipcMain.removeAllListeners('ownership:released')
  ipcMain.on('ownership:released', onReleased)

  return {
    requestWindowRelease,
    dispose: () => {
      for (const pending of pendingReleases.values()) {
        pending.resolve(null)
      }
      pendingReleases.clear()
      for (const entry of timedOutReleases.values()) {
        clearTimeout(entry.timer)
      }
      timedOutReleases.clear()
      ipcMain.removeHandler('ownership:get')
      ipcMain.removeHandler('ownership:select')
      ipcMain.removeHandler('ownership:release')
      ipcMain.removeHandler('ownership:reopenLastClosed')
      ipcMain.removeHandler('ownership:openMainWindow')
      ipcMain.removeListener('ownership:released', onReleased)
    }
  }
}
