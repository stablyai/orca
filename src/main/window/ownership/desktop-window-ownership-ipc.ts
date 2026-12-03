import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { appWindowByKey, isFullTrustWindowSender, windowOfSender } from '../app-window-registry'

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

export function waitUntilDesktopWindowReady(
  runtime: OrcaRuntimeService,
  windowKey: string,
  timeoutMs: number
): Promise<boolean> {
  const entry = appWindowByKey(windowKey)
  if (!entry) {
    return Promise.resolve(false)
  }
  if (runtime.hasLayoutSubscription(windowKey)) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    const win = entry.window
    const contents = win.webContents
    const settle = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsubscribeReady()
      win.off('closed', onFailure)
      contents.off('destroyed', onFailure)
      contents.off('render-process-gone', onFailure)
      contents.off('did-fail-load', onFailLoad)
      resolve(ready)
    }
    const onFailure = (): void => settle(false)
    const onFailLoad = (
      _event: Electron.Event,
      _errorCode: number,
      _errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean
    ): void => {
      if (isMainFrame) {
        settle(false)
      }
    }
    const unsubscribeReady = runtime.onLayoutSubscriptionReady((readyKey) => {
      if (readyKey === windowKey) {
        settle(true)
      }
    })
    const timer = setTimeout(() => settle(false), timeoutMs)
    timer.unref?.()
    win.once('closed', onFailure)
    contents.once('destroyed', onFailure)
    contents.once('render-process-gone', onFailure)
    contents.on('did-fail-load', onFailLoad)
    if (runtime.hasLayoutSubscription(windowKey)) {
      settle(true)
    }
  })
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
      const identity = workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
      const ownerKey = runtime.windowOwnership.ownerOf(identity)
      let targetEntry = appWindowByKey(ownerKey)
      if (!targetEntry && ownerKey === MAIN_WINDOW_KEY) {
        const win = await Promise.resolve(openMainWindow())
        targetEntry = windowOfSender(win.webContents)
      }
      if (!targetEntry) {
        return { ok: false }
      }
      // Temporary activation payload; O1d unifies ownership:select behind selectWorkspace.
      const repoId = workspace.workspaceKey.includes('::')
        ? getRepoIdFromWorktreeId(workspace.workspaceKey)
        : null
      if (repoId !== null) {
        targetEntry.window.webContents.send('ui:activateWorktree', {
          repoId,
          worktreeId: workspace.workspaceKey
        })
      }
      if (options?.focus !== false && !isBackgroundLaunch()) {
        if (targetEntry.window.isMinimized()) {
          targetEntry.window.restore()
        }
        targetEntry.window.show()
        targetEntry.window.focus()
      }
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
      ipcMain.removeListener('ownership:released', onReleased)
    }
  }
}
