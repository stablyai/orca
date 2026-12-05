import { ipcMain, type IpcMainEvent } from 'electron'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
  parseOwnershipAgentLaunchAck,
  parseOwnershipAgentLaunchRequest,
  type ClaimResult,
  type OwnershipAgentLaunchResult,
  type OwnershipReleaseRequest,
  type OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, isFullTrustWindowSender, windowOfSender } from '../app-window-registry'
import { registerBotOpenRoutingIpc, resetBotOpenRoutingState } from './bot-open-routing'
import { waitUntilDesktopWindowReady } from './desktop-window-readiness'
import { createWorkspaceAgentLaunchRouter } from './workspace-agent-launch-router'
import { openMainWindowIfAvailable, selectWorkspace } from './workspace-selection'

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
  const launchRouter = createWorkspaceAgentLaunchRouter({
    ownerOf: (ws) => runtime.windowOwnership.ownerOf?.(ws) ?? MAIN_WINDOW_KEY,
    isWindowClosing: (windowKey) => runtime.windowOwnership.isWindowClosing?.(windowKey) ?? false,
    waitForOwnershipSettled: () =>
      runtime.windowOwnership.waitForOwnershipSettled?.() ?? Promise.resolve(),
    resolveWindow: (windowKey) => {
      const entry = appWindowByKey(windowKey)
      if (!entry) {
        return null
      }
      const win = entry.window
      const contents = win.webContents
      return {
        webContentsId: entry.webContentsId,
        isDestroyed: () => win.isDestroyed() || contents.isDestroyed(),
        send: (channel, payload) => contents.send(channel, payload),
        onceGone: (listener) => {
          win.once('closed', listener)
          contents.once('destroyed', listener)
          contents.once('render-process-gone', listener)
          return () => {
            win.off('closed', listener)
            contents.off('destroyed', listener)
            contents.off('render-process-gone', listener)
          }
        }
      }
    },
    openMainWindow: () => openMainWindowIfAvailable(),
    waitUntilWindowReady: (windowKey, timeoutMs) =>
      typeof runtime.hasLayoutSubscription === 'function'
        ? waitUntilDesktopWindowReady(runtime, windowKey, timeoutMs)
        : Promise.resolve(appWindowByKey(windowKey) !== null)
  })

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

  const registeredHandlers: string[] = []
  const assertFullTrust = (channel: string, sender: Electron.WebContents): void => {
    if (!isFullTrustWindowSender(sender)) {
      throw new Error(`Unauthorized ${channel} sender`)
    }
  }
  const bindHandler = <T extends Parameters<typeof ipcMain.handle>[1]>(
    channel: string,
    handler: T
  ): void => {
    registeredHandlers.push(channel)
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, handler)
  }

  bindHandler('ownership:get', (event) => {
    assertFullTrust('ownership:get', event.sender)
    return runtime.windowOwnership.claimsSnapshot()
  })

  bindHandler('ownership:listOtherWindowTabs', (event) => {
    assertFullTrust('ownership:listOtherWindowTabs', event.sender)
    const askingWindowKey = windowOfSender(event.sender)?.windowKey ?? MAIN_WINDOW_KEY
    return runtime.windowOwnership.groups.listOtherWindowTabs(askingWindowKey)
  })

  bindHandler(
    'ownership:select',
    async (
      event,
      workspace: WindowWorkspaceRef,
      options?: { focus?: boolean; tabId?: string }
    ): Promise<{ ok: boolean }> => {
      assertFullTrust('ownership:select', event.sender)
      if (
        !isPlainObject(workspace) ||
        typeof workspace.hostId !== 'string' ||
        typeof workspace.workspaceKey !== 'string' ||
        workspace.workspaceKey.length === 0
      ) {
        return { ok: false }
      }
      const identity = workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
      const tabId =
        typeof options?.tabId === 'string' && options.tabId.length > 0 ? options.tabId : undefined
      // Use the gated main-window opener registered by main-window-actions (N2).
      const ok = await selectWorkspace(identity, {
        focus: options?.focus !== false,
        ...(tabId ? { tabId } : {})
      })
      return { ok }
    }
  )

  bindHandler(
    'ownership:reopenLastClosed',
    async (event, expectedWindowKey?: unknown): Promise<ClaimResult | null> => {
      assertFullTrust('ownership:reopenLastClosed', event.sender)
      const key =
        typeof expectedWindowKey === 'string' && expectedWindowKey.length > 0
          ? expectedWindowKey
          : undefined
      return runtime.windowOwnership.reopenLastClosedWindow(
        key ? { expectedWindowKey: key } : undefined
      )
    }
  )

  registerBotOpenRoutingIpc(bindHandler, assertFullTrust)

  bindHandler(
    OWNERSHIP_LAUNCH_AGENT_CHANNEL,
    async (event, rawRequest: unknown): Promise<OwnershipAgentLaunchResult> => {
      assertFullTrust(OWNERSHIP_LAUNCH_AGENT_CHANNEL, event.sender)
      const parsed = parseOwnershipAgentLaunchRequest(rawRequest)
      return parsed ? launchRouter.dispatch(parsed) : { ok: false, code: 'invalid_request' }
    }
  )

  const onLaunchAgentResult = (event: IpcMainEvent, raw: unknown): void => {
    const ack = parseOwnershipAgentLaunchAck(raw)
    if (!ack) {
      return
    }
    launchRouter.handleRendererReply(event.sender.id, ack)
  }
  ipcMain.removeAllListeners(OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL)
  ipcMain.on(OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL, onLaunchAgentResult)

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
      launchRouter.dispose()
      resetBotOpenRoutingState()
      for (const pending of pendingReleases.values()) {
        pending.resolve(null)
      }
      pendingReleases.clear()
      for (const entry of followUpReleases.values()) {
        clearTimeout(entry.timer)
      }
      followUpReleases.clear()
      for (const ch of registeredHandlers) {
        ipcMain.removeHandler(ch)
      }
      ipcMain.removeListener(OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL, onLaunchAgentResult)
      ipcMain.removeListener('ownership:released', onReleased)
    }
  }
}
