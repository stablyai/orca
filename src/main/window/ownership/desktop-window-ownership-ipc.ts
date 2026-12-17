import { ipcMain, type IpcMainEvent } from 'electron'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { OWNERSHIP_ACTIVATE_WORKTREE_RESULT_CHANNEL } from '../../../shared/window-ownership/workspace-activation-result'
import {
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
  parseOwnershipAgentLaunchAck,
  parseOwnershipAgentLaunchRequest,
  type OwnershipAgentLaunchResult,
  type OwnershipReleaseRequest
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import type { MainOwnershipReleaseResponse } from '../../runtime/window-ownership/window-ownership-ports'
import {
  parseOwnershipReleaseResponse,
  settleAllHeldInput
} from './ownership-release-response-parser'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, isFullTrustWindowSender, windowOfSender } from '../app-window-registry'
import { resolveWindowDropTarget } from './window-drop-target'
import { registerBotOpenRoutingIpc, resetBotOpenRoutingState } from './bot-open-routing'
import { waitUntilDesktopWindowReady } from './desktop-window-readiness'
import { createWorkspaceAgentLaunchRouter } from './workspace-agent-launch-router'
import { openMainWindowIfAvailable, selectWorkspaceWithResult } from './workspace-selection'
import { settleWorkspaceActivationReply } from './workspace-activation-reply-router'

const FOLLOW_UP_RELEASE_TTL_MS = 10_000

type PendingRelease = {
  readonly webContentsId: number
  readonly workspaces: ReadonlySet<WorkspaceIdentity>
  readonly resolve: (response: MainOwnershipReleaseResponse | null) => void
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

export function installDesktopWindowOwnershipIpc(deps: {
  readonly runtime: OrcaRuntimeService
  readonly onLateHeldInput?: (
    ptyId: string,
    segments: readonly MainHeldPtyInputSegment[],
    allowedWorkspaces: ReadonlySet<WorkspaceIdentity>
  ) => void
}): {
  readonly requestWindowRelease: (
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ) => Promise<MainOwnershipReleaseResponse | null>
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
  ): Promise<MainOwnershipReleaseResponse | null> => {
    const entry = appWindowByKey(windowKey)
    if (!entry) {
      return Promise.resolve(null)
    }
    const allowedWorkspaces = new Set<WorkspaceIdentity>(request.workspaces)
    return new Promise<MainOwnershipReleaseResponse | null>((resolve) => {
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
      const settle = (response: MainOwnershipReleaseResponse | null): void => {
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

  bindHandler('ownership:get', async (event) => {
    assertFullTrust('ownership:get', event.sender)

    await runtime.windowOwnership.claimsReady

    return runtime.windowOwnership.claimsSnapshot()
  })

  bindHandler('ownership:dropTarget', (event, x: number, y: number) => {
    assertFullTrust('ownership:dropTarget', event.sender)
    return resolveWindowDropTarget(windowOfSender(event.sender), x, y)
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
    ): Promise<{ ok: boolean; reason?: string }> => {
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
      const result = await selectWorkspaceWithResult(identity, {
        focus: options?.focus !== false,
        awaitActivation: true,
        ...(tabId ? { tabId } : {})
      })
      return result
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

  const onActivateWorktreeResult = (event: IpcMainEvent, raw: unknown): void => {
    if (!isFullTrustWindowSender(event.sender)) {
      return
    }
    settleWorkspaceActivationReply(event.sender, raw)
  }
  ipcMain.removeAllListeners(OWNERSHIP_ACTIVATE_WORKTREE_RESULT_CHANNEL)
  ipcMain.on(OWNERSHIP_ACTIVATE_WORKTREE_RESULT_CHANNEL, onActivateWorktreeResult)

  const onReleased = (event: IpcMainEvent, raw: unknown): void => {
    const response = parseOwnershipReleaseResponse(raw, event.sender)
    if (!response) {
      return
    }
    const pending = pendingReleases.get(response.transferId)
    if (pending) {
      if (pending.webContentsId === event.sender.id) {
        // Keep transferId briefly so post-reply keys drained on detach/moved still deliver (R1).
        rememberFollowUpRelease(response.transferId, pending.webContentsId, pending.workspaces)
        pending.resolve(response)
      } else {
        settleAllHeldInput(response.heldInput, false)
      }
      return
    }
    const followUp = followUpReleases.get(response.transferId)
    if (followUp && followUp.webContentsId === event.sender.id) {
      for (const [ptyId, segments] of Object.entries(response.heldInput)) {
        if (!onLateHeldInput) {
          settleHeldPtyInput(segments, false)
        } else {
          onLateHeldInput(ptyId, segments, followUp.workspaces)
        }
      }
      return
    }
    settleAllHeldInput(response.heldInput, false)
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
      ipcMain.removeListener(OWNERSHIP_ACTIVATE_WORKTREE_RESULT_CHANNEL, onActivateWorktreeResult)
      ipcMain.removeListener('ownership:released', onReleased)
    }
  }
}
