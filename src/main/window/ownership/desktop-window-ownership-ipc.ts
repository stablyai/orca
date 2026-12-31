import { ipcMain, type IpcMainEvent } from 'electron'
import { parseExactHostId } from '#shared/window-ownership/window-claim-codec'
import { isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalPaneRevealTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { revealTerminalPaneInWindow } from '../renderer-relays/terminal-pane-reveal-relay'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { parseBotOpenTarget } from '../../../shared/window-ownership/bot-open-request'
import * as claims from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
  OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL,
  OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_SETTLED_CHANNEL,
  parseNotesWorkspaceRef,
  parseOwnershipAgentLaunchAck,
  parseOwnershipAgentLaunchRequest,
  parseOwnershipNotesSendTargetsReply,
  parseOwnershipSendNotesToAgentInput,
  parseOwnershipSendNotesToAgentReply,
  type OwnershipAgentLaunchResult,
  type OwnershipReleaseRequest
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { MainOwnershipReleaseResponse } from '../../runtime/window-ownership/window-ownership-ports'
import {
  parseOwnershipReleaseResponse,
  settleAllHeldInput
} from './ownership-release-response-parser'
import {
  appWindowByKey,
  isAppWindowRendererCrashed,
  isFullTrustWindowSender,
  windowOfSender
} from '../app-window-registry'
import { resolveWindowDropTarget } from './window-drop-target'
import { registerBotOpenRoutingIpc, resetBotOpenRoutingState } from './bot-open-routing'
import type { DesktopWindowOwnershipCore } from './desktop-window-ownership-core'
import { createWorkspaceAgentLaunchRouter } from './workspace-agent-launch-router'
import { createWorkspaceNotesSendRouter } from './workspace-notes-send-router'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import { isFolderReveal, openMainWindowIfAvailable, selectWorkspace } from './workspace-selection'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const FOLLOW_UP_RELEASE_TTL_MS = 10_000

type PendingRelease = {
  readonly webContentsId: number
  readonly workspaces: ReadonlySet<claims.WorkspaceIdentity>
  readonly resolve: (response: MainOwnershipReleaseResponse | null) => void
  readonly cleanup: () => void
}

type FollowUpRelease = {
  readonly webContentsId: number
  readonly workspaces: ReadonlySet<claims.WorkspaceIdentity>
  readonly timer: ReturnType<typeof setTimeout>
}

type DesktopWindowOwnershipIpcCore = Pick<
  DesktopWindowOwnershipCore,
  | 'ownerOf'
  | 'isWindowClosing'
  | 'waitForOwnershipSettled'
  | 'waitUntilWindowReady'
  | 'claimsSnapshot'
  | 'listOtherWindowTabs'
  | 'deliverLateHeldInput'
>

async function selectTerminalPane(
  identity: claims.WorkspaceIdentity,
  target: TerminalPaneRevealTarget,
  focus: boolean
): Promise<{ ok: boolean }> {
  // 终端标签可能已经关闭，须等所属窗口确认指定面板已显示。
  let shown: Promise<boolean> | undefined
  const selected = await selectWorkspace(identity, {
    focus,
    tabId: target.tabId,
    deliver: (window) => {
      shown = revealTerminalPaneInWindow(
        window,
        { ...target, requireOwner: true },
        ipcMain,
        () => {}
      )
    }
  })
  return { ok: selected && (await shown) === true }
}

export function installDesktopWindowOwnershipIpc(deps: {
  readonly core: DesktopWindowOwnershipIpcCore
}): {
  readonly requestWindowRelease: (
    windowKey: string,
    request: OwnershipReleaseRequest,
    timeoutMs: number
  ) => Promise<MainOwnershipReleaseResponse | null>
  readonly dispose: () => void
} {
  const { core } = deps
  const pendingReleases = new Map<string, PendingRelease>()
  const followUpReleases = new Map<string, FollowUpRelease>()
  const launchRouter = createWorkspaceAgentLaunchRouter({
    ownerOf: (ws) => core.ownerOf(ws),
    isWindowClosing: (windowKey) => core.isWindowClosing(windowKey),
    waitForOwnershipSettled: () => core.waitForOwnershipSettled(),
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
        send: (channel, request) => {
          if (request.payload.kind === 'foreground') {
            safelyRevealWindow(win)
          }
          contents.send(channel, request)
        },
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
    waitUntilWindowReady: (windowKey, timeoutMs) => core.waitUntilWindowReady(windowKey, timeoutMs)
  })

  const notesSendRouter = createWorkspaceNotesSendRouter({
    ownerOf: (ws) => core.ownerOf(ws),
    claimsSnapshot: () => core.claimsSnapshot(),
    notifyLateSendSettled: (askingWindowKey, notice) => {
      const entry = appWindowByKey(askingWindowKey)
      if (!entry || isAppWindowRendererCrashed(entry)) {
        return
      }
      const win = entry.window
      const contents = win.webContents
      if (win.isDestroyed() || contents.isDestroyed()) {
        return
      }
      try {
        contents.send(OWNERSHIP_SEND_NOTES_TO_AGENT_SETTLED_CHANNEL, notice)
      } catch {
        // Ignore send failures if the asking window closed concurrently.
      }
    },
    resolveWindow: (windowKey) => {
      const entry = appWindowByKey(windowKey)
      if (!entry || isAppWindowRendererCrashed(entry)) {
        return null
      }
      const win = entry.window
      const contents = win.webContents
      return {
        webContentsId: entry.webContentsId,
        isDestroyed: () => win.isDestroyed() || contents.isDestroyed(),
        send: (channel, payload) => {
          contents.send(channel, payload)
        },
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
    }
  })

  const rememberFollowUpRelease = (
    transferId: string,
    webContentsId: number,
    workspaces: ReadonlySet<claims.WorkspaceIdentity>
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
    const allowedWorkspaces = new Set<claims.WorkspaceIdentity>(request.workspaces)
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
        // Keep transferId briefly so late replies still deliver held keys to current owners.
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
    return core.claimsSnapshot()
  })

  bindHandler('ownership:dropTarget', (event, x: number, y: number) => {
    assertFullTrust('ownership:dropTarget', event.sender)
    return resolveWindowDropTarget(windowOfSender(event.sender), x, y)
  })
  bindHandler('ownership:listOtherWindowTabs', async (event, alsoIn?: readonly unknown[]) => {
    assertFullTrust('ownership:listOtherWindowTabs', event.sender)
    const askingWindowKey = windowOfSender(event.sender)?.windowKey ?? claims.MAIN_WINDOW_KEY
    const refs = alsoIn?.map((raw) => {
      const ref = parseNotesWorkspaceRef(raw)
      if (!ref) {
        throw new Error('Invalid workspace.')
      }
      return ref
    })
    const tabs = await core.listOtherWindowTabs(askingWindowKey, refs)
    return tabs.map((tab) => {
      const entry = appWindowByKey(tab.windowKey)
      return { ...tab, isWindowOpen: entry !== null && !isAppWindowRendererCrashed(entry) }
    })
  })

  bindHandler(
    'ownership:select',
    async (
      event,
      workspace: claims.WindowWorkspaceRef,
      options?: {
        focus?: boolean
        tabId?: string
        terminalLeafId?: string
        portUrl?: string
        revealFolderPath?: string
        providesInitialSurface?: boolean
      }
    ): Promise<{ ok: boolean }> => {
      assertFullTrust('ownership:select', event.sender)
      if (
        !isPlainRecord(workspace) ||
        typeof workspace.hostId !== 'string' ||
        typeof workspace.workspaceKey !== 'string' ||
        workspace.workspaceKey.length === 0
      ) {
        return { ok: false }
      }
      const portUrl = options?.portUrl
      if (portUrl !== undefined) {
        const host = parseRoutableExecutionHostId(workspace.hostId)
        if (
          !host ||
          host.id !== workspace.hostId ||
          host.kind === 'ssh' ||
          options?.tabId !== undefined ||
          !parseBotOpenTarget({ kind: 'web', url: portUrl, background: false })
        ) {
          return { ok: false }
        }
      }
      const path = options?.revealFolderPath
      if (path !== undefined && !isFolderReveal(workspace.hostId, options)) {
        return { ok: false }
      }
      const identity = claims.workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
      const tabId =
        typeof options?.tabId === 'string' && options.tabId.length > 0 ? options.tabId : undefined
      const leafId = options?.terminalLeafId
      if (leafId !== undefined) {
        const executionHostId = parseExactHostId(workspace.hostId)
        if (
          !executionHostId ||
          !tabId ||
          typeof leafId !== 'string' ||
          !isTerminalLeafId(leafId) ||
          portUrl !== undefined ||
          path !== undefined ||
          options?.providesInitialSurface
        ) {
          return { ok: false }
        }
        return selectTerminalPane(
          identity,
          { worktreeId: workspace.workspaceKey, executionHostId, tabId, leafId },
          options?.focus !== false
        )
      }
      // Use the gated main-window opener registered by main-window-actions.
      const ok = await selectWorkspace(identity, {
        focus: options?.focus !== false,
        ...(portUrl ? { portUrl } : {}),
        ...(path ? { revealFolderPath: path } : {}),
        ...(tabId ? { tabId } : {}),
        ...(options?.providesInitialSurface === true ? { providesInitialSurface: true } : {})
      })
      return { ok }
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

  bindHandler(OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL, async (event, rawWorkspace: unknown) => {
    assertFullTrust(OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL, event.sender)
    const workspace = parseNotesWorkspaceRef(rawWorkspace)
    if (!workspace) {
      return []
    }
    const askingWindowKey = windowOfSender(event.sender)?.windowKey ?? claims.MAIN_WINDOW_KEY
    return await notesSendRouter.listTargets(askingWindowKey, workspace)
  })

  bindHandler(OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL, async (event, rawInput: unknown) => {
    assertFullTrust(OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL, event.sender)
    const input = parseOwnershipSendNotesToAgentInput(rawInput)
    if (!input) {
      return { status: 'not-writable', code: 'invalid-request' }
    }
    const askingWindowKey = windowOfSender(event.sender)?.windowKey ?? claims.MAIN_WINDOW_KEY
    return await notesSendRouter.sendNotes(askingWindowKey, input)
  })

  const onNotesSendTargetsReply = (event: IpcMainEvent, raw: unknown): void => {
    if (!isFullTrustWindowSender(event.sender)) {
      return
    }
    const reply = parseOwnershipNotesSendTargetsReply(raw)
    if (!reply) {
      return
    }
    notesSendRouter.handleTargetsReply(event.sender.id, reply)
  }
  ipcMain.removeAllListeners(OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL)
  ipcMain.on(OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL, onNotesSendTargetsReply)

  const onSendNotesToAgentReply = (event: IpcMainEvent, raw: unknown): void => {
    if (!isFullTrustWindowSender(event.sender)) {
      return
    }
    const reply = parseOwnershipSendNotesToAgentReply(raw)
    if (!reply) {
      return
    }
    notesSendRouter.handleSendReply(event.sender.id, reply)
  }
  ipcMain.removeAllListeners(OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL)
  ipcMain.on(OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL, onSendNotesToAgentReply)

  const onReleased = (event: IpcMainEvent, raw: unknown): void => {
    const response = parseOwnershipReleaseResponse(raw, event.sender)
    if (!response) {
      return
    }
    const pending = pendingReleases.get(response.transferId)
    if (pending) {
      if (pending.webContentsId === event.sender.id) {
        // Keep transferId briefly so post-reply keys drained on detach/moved still deliver.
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
        core.deliverLateHeldInput(ptyId, segments, followUp.workspaces, followUp.webContentsId)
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
      notesSendRouter.dispose()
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
      ipcMain.removeListener(OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL, onNotesSendTargetsReply)
      ipcMain.removeListener(OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL, onSendNotesToAgentReply)
      ipcMain.removeListener('ownership:released', onReleased)
    }
  }
}
