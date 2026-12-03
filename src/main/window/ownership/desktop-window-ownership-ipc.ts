import { ipcMain, type IpcMainEvent } from 'electron'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, isFullTrustWindowSender } from '../app-window-registry'
import { selectWorkspace } from './workspace-selection'

const FOLLOW_UP_RELEASE_TTL_MS = 10_000

type PendingRelease = {
  readonly webContentsId: number
  readonly workspaces: ReadonlySet<WorkspaceIdentity>
  readonly resolve: (response: OwnershipReleaseResponse | null) => void
  readonly cleanup: () => void
}

type FollowUpRelease = {
  readonly webContentsId: number
  readonly workspaces: ReadonlySet<WorkspaceIdentity>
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
  readonly onLateHeldInput?: (
    ptyId: string,
    text: string,
    allowedWorkspaces: ReadonlySet<WorkspaceIdentity>
  ) => void
}): {
  readonly requestWindowRelease: (
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ) => Promise<OwnershipReleaseResponse | null>
  readonly dispose: () => void
} {
  const { runtime, onLateHeldInput } = deps
  const pendingReleases = new Map<string, PendingRelease>()
  const followUpReleases = new Map<string, FollowUpRelease>()

  const rememberFollowUpRelease = (
    transferId: string,
    webContentsId: number,
    workspaces: ReadonlySet<WorkspaceIdentity>
  ): void => {
    const existing = followUpReleases.get(transferId)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const expiry = setTimeout(() => {
      followUpReleases.delete(transferId)
    }, FOLLOW_UP_RELEASE_TTL_MS)
    expiry.unref?.()
    followUpReleases.set(transferId, { webContentsId, workspaces, timer: expiry })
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
    const allowedWorkspaces = new Set<WorkspaceIdentity>(request.workspaces)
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
        rememberFollowUpRelease(request.transferId, entry.webContentsId, allowedWorkspaces)
        settle(null)
      }, timeoutMs)
      timer.unref?.()
      pendingReleases.set(request.transferId, {
        webContentsId: entry.webContentsId,
        workspaces: allowedWorkspaces,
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
      // Use the gated main-window opener registered by main-window-actions (N2).
      const ok = await selectWorkspace(identity, {
        focus: options?.focus !== false
      })
      return { ok }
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
        // Keep transferId briefly so post-reply keys drained on detach/moved still deliver (R1).
        rememberFollowUpRelease(response.transferId, pending.webContentsId, pending.workspaces)
        pending.resolve(response)
      }
      return
    }
    const followUp = followUpReleases.get(response.transferId)
    if (followUp && followUp.webContentsId === event.sender.id) {
      for (const [ptyId, text] of Object.entries(response.heldInput)) {
        onLateHeldInput?.(ptyId, text, followUp.workspaces)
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
      for (const entry of followUpReleases.values()) {
        clearTimeout(entry.timer)
      }
      followUpReleases.clear()
      ipcMain.removeHandler('ownership:get')
      ipcMain.removeHandler('ownership:select')
      ipcMain.removeListener('ownership:released', onReleased)
    }
  }
}
