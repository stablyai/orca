import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_CORE_IPC_NOTIFY_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD,
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  type BackendCoreIpcInvokeChannel,
  type BackendCoreIpcNotifyChannel
} from '../../../shared/backend/backend-runtime-contract'
import { PR_REFRESH_BACKEND_INCARNATION } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type {
  AgentAwakeLeaseHostMessage,
  AgentStatusWindowPush
} from '../../agent-hooks/window/agent-status-window-push'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import { recordCoalescedCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { getWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { mainProcessState as state } from '../../startup/main-process-state'
import { clearClosedMainWorkingBaselineForPane } from '../../startup/main-window/closed-main-effect-delegate'
import { sendAgentStatusToFullWindows } from '../../startup/main-window/main-window-agent-status'
import {
  appWindowByKey,
  appWindowOfKind,
  focusedFullWindow,
  mainWindowWebContents,
  windowOfSender
} from '../../window/app-window-registry'
import { ownerOfTab, sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import * as windowTitleStatus from '../../window/window-title-status'
import { broadcastWhenWslDistroRunning } from '../preflight/preflight-wsl-refusal-retry'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendCoreIpcForwarder = {
  register(): void
  dispose(): void
  listRepos(event: IpcMainInvokeEvent): Promise<unknown>
}

const PORT_DISCONNECTED_MESSAGE = 'Orca disconnected. Try again after it reconnects.'

function maybeBroadcastWslRetry(result: unknown, arg: unknown, key: string): void {
  if (
    typeof result === 'object' &&
    result !== null &&
    'refusedWslDistro' in result &&
    typeof result.refusedWslDistro === 'string' &&
    typeof arg === 'object' &&
    arg !== null &&
    'repoId' in arg &&
    typeof arg.repoId === 'string' &&
    arg.repoId
  ) {
    broadcastWhenWslDistroRunning(result.refusedWslDistro, `${key}:${arg.repoId}`)
  }
}

const FULL_WINDOW_AGENT_STATUS_CHANNELS = new Set([
  'agentStatus:migrationUnsupported',
  'agentStatus:migrationUnsupportedClear',
  'agentStatus:legacyWorkerTerminalRecovery',
  'agentStatus:restartOffersChanged'
])

function resolveOwnerKey(
  worktreeId: string,
  connectionId: string | null | undefined,
  tabId?: string
) {
  const ws =
    state.core.runtime?.resolveWorkspaceIdentity(worktreeId, { connectionId }) ??
    workspaceIdentityFor(worktreeId, { connectionId })
  return {
    ws,
    ownerKey: getWindowOwnershipReader() ? ownerOfTab(ws, tabId ?? null) : MAIN_WINDOW_KEY
  }
}

/** Tag snapshot rows owned by another live window as `observeOnly` for the requesting window. */
export function tagAgentStatusSnapshotForSender(
  entries: AgentStatusIpcPayload[],
  sender: WebContents | null | undefined
): AgentStatusIpcPayload[] {
  const senderWindow = sender ? windowOfSender(sender) : null
  if (!senderWindow) {
    return entries
  }
  return entries.map((enriched) => {
    if (!enriched.worktreeId) {
      return enriched
    }
    const { ownerKey } = resolveOwnerKey(enriched.worktreeId, enriched.connectionId, enriched.tabId)
    const target =
      appWindowByKey(ownerKey) ?? (ownerKey === MAIN_WINDOW_KEY ? focusedFullWindow() : null)
    return target && target.webContentsId !== senderWindow.webContentsId
      ? { ...enriched, observeOnly: true as const }
      : enriched
  })
}

/** Route backend `runtime-ipc.host` agentStatus channels into main's window/title/awake/breadcrumb targets. */
export function routeAgentStatusHostSend(channel: string, args: unknown[]): boolean {
  if (channel === 'agentStatus:set') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend publisher sends typed AgentStatusWindowPush; shape is checked below.
    const push = args[0] as AgentStatusWindowPush | undefined
    if (!push || typeof push !== 'object' || !('kind' in push)) {
      return true
    }
    if (push.kind === 'structured' && push.worktreeId && push.paneKey) {
      const { ws, ownerKey } = resolveOwnerKey(push.worktreeId, push.connectionId, push.tabId)
      if (getWindowOwnershipReader()?.hasNonMainOwners?.() && ownerKey !== MAIN_WINDOW_KEY) {
        windowTitleStatus.notifyWindowTitleAgentStatusEvent(push.statusEvent, ws, {
          secondaryOnly: true
        })
      } else {
        windowTitleStatus.clearWindowTitleAgentStatus(push.paneKey)
      }
    } else if (push.kind === 'providerSessionOnly') {
      const target = push.worktreeId
        ? appWindowByKey(resolveOwnerKey(push.worktreeId, push.connectionId, push.tabId).ownerKey)
            ?.window.webContents
        : null
      if (target) {
        target.send('agentStatus:set', push.statusEvent)
      } else if (!push.worktreeId) {
        sendToMainWindow('agentStatus:set', push.statusEvent)
      }
    } else if (push.kind === 'live') {
      sendAgentStatusToFullWindows(push.statusEvent, push.worktreeId, push.connectionId)
      appWindowOfKind('dashboard')?.webContents.send('agentStatus:set', push.statusEvent)
      if (push.recordBreadcrumb) {
        const { agentType, state: agentState } = push.recordBreadcrumb
        recordCoalescedCrashBreadcrumb({
          name: 'agent_state_changed',
          data: { agentType, state: agentState },
          coalesceKey: `agent:${agentType}:${agentState}`,
          minIntervalMs: 30_000
        })
      }
    }
    return true
  }
  if (channel === 'agentStatus:clear') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend publisher sends typed clear payloads; fields are checked below.
    const clear = args[0] as AgentStatusClearIpcPayload | undefined
    if (clear && typeof clear === 'object') {
      if ('paneKey' in clear && typeof clear.paneKey === 'string') {
        clearClosedMainWorkingBaselineForPane(clear.paneKey)
        windowTitleStatus.clearWindowTitleAgentStatus(clear.paneKey)
      }
      sendToAllFullWindows('agentStatus:clear', clear)
      appWindowOfKind('dashboard')?.webContents.send('agentStatus:clear', clear)
    }
    return true
  }
  if (FULL_WINDOW_AGENT_STATUS_CHANNELS.has(channel)) {
    sendToAllFullWindows(channel, args[0] ?? {})
    return true
  }
  if (channel === 'agentStatus:awakeLease') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend publisher sends typed awake-lease messages over the trusted runtime port.
    const lease = args[0] as AgentAwakeLeaseHostMessage | undefined
    if (lease?.op === 'update') {
      state.agentAwakeService?.updateStatus(lease.paneKey, lease.status)
    } else if (lease?.op === 'freshness') {
      state.agentAwakeService?.observeStatusFreshness(lease.status)
    }
    return true
  }
  return false
}

/** Forwards Row 7a IPC channels from Electron main to the backend utility process. */
export function createBackendCoreIpcForwarder(
  backend: BackendRuntimeControlClient,
  options: {
    trackSender: (sender: WebContents) => void
    getBackendIncarnation: () => string | null
    noteAiVaultScanProgress?: (scanKey: string, active: boolean) => void
  }
): BackendCoreIpcForwarder {
  const { disconnected, startFailed, unavailableTimeout } = backendRoleMessages('runtime')
  const unavailableMessages = new Set([
    disconnected,
    startFailed,
    unavailableTimeout,
    PORT_DISCONNECTED_MESSAGE
  ])
  const activeControllers = new Set<AbortController>()

  const isCurrentRenderer = ({
    sender,
    senderFrame
  }: Pick<IpcMainInvokeEvent | IpcMainEvent, 'sender' | 'senderFrame'>): boolean =>
    !sender.isDestroyed() && senderFrame === sender.mainFrame

  const forwardInvoke = async (
    channel: BackendCoreIpcInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[]
  ): Promise<unknown> => {
    if (!isCurrentRenderer(event)) {
      throw new Error(`Core IPC call (${channel}) must originate from the current main frame`)
    }
    if (channel === 'gh:reportVisiblePRRefreshCandidates') {
      const incarnation = options.getBackendIncarnation()
      const report = args[0]
      // A report sent before restart can arrive before the replacement has seen any generation.
      if (
        !incarnation ||
        typeof report !== 'object' ||
        report === null ||
        !('backendIncarnation' in report) ||
        report.backendIncarnation !== incarnation
      ) {
        return false
      }
    }
    options.trackSender(event.sender)
    const controller = new AbortController()
    activeControllers.add(controller)
    const lifetime = abortWhenRendererGone(event.sender)
    const abortCall = (): void => controller.abort()
    lifetime.signal.addEventListener('abort', abortCall, { once: true })
    try {
      const result = await backend.callRuntimeControl(
        BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        { channel, args, senderId: event.sender.id },
        controller.signal
      )
      if (channel === 'aiVault:getScanProgress' && typeof args[0] === 'string') {
        options.noteAiVaultScanProgress?.(args[0], result !== null && result !== undefined)
      }
      if (channel === 'hooks:readIssueCommand' || channel === 'repos:getBaseRefDefault') {
        const key = channel === 'hooks:readIssueCommand' ? 'issue-command' : 'base-ref-default'
        maybeBroadcastWslRetry(result, args[0], key)
      }
      if (channel === 'agentStatus:getSnapshot' && Array.isArray(result)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Array.isArray guards it and the getSnapshot handler returns AgentStatusIpcPayload[].
        return tagAgentStatusSnapshotForSender(result as AgentStatusIpcPayload[], event.sender)
      }
      return result
    } catch (error) {
      if (error instanceof Error && unavailableMessages.has(error.message)) {
        throw Object.assign(new Error(`${BACKEND_RUNTIME_UNAVAILABLE_CODE}: ${error.message}`), {
          code: BACKEND_RUNTIME_UNAVAILABLE_CODE
        })
      }
      throw error
    } finally {
      activeControllers.delete(controller)
      lifetime.signal.removeEventListener('abort', abortCall)
      lifetime.dispose()
    }
  }

  const forwardNotify = (
    channel: BackendCoreIpcNotifyChannel,
    event: IpcMainEvent,
    args: unknown[]
  ): void => {
    if (!isCurrentRenderer(event)) {
      return
    }
    if (channel === 'agentStatus:listVerdicts' && event.sender !== mainWindowWebContents()) {
      return
    }
    options.trackSender(event.sender)
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD, {
        channel,
        args,
        senderId: event.sender.id
      })
      .catch(() => {})
  }

  const removeHandlers = (): void => {
    ipcMain.removeHandler(PR_REFRESH_BACKEND_INCARNATION)
    for (const channel of BACKEND_CORE_IPC_INVOKE_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
    for (const channel of BACKEND_CORE_IPC_NOTIFY_CHANNELS) {
      ipcMain.removeAllListeners(channel)
    }
  }

  return {
    listRepos: (event) => forwardInvoke('repos:list', event, []),
    register(): void {
      removeHandlers()
      ipcMain.handle(PR_REFRESH_BACKEND_INCARNATION, (event) =>
        isCurrentRenderer(event) ? options.getBackendIncarnation() : null
      )
      for (const channel of BACKEND_CORE_IPC_INVOKE_CHANNELS) {
        ipcMain.handle(channel, (event, ...args: unknown[]) => forwardInvoke(channel, event, args))
      }
      for (const channel of BACKEND_CORE_IPC_NOTIFY_CHANNELS) {
        ipcMain.on(channel, (event, ...args: unknown[]) => forwardNotify(channel, event, args))
      }
    },
    dispose(): void {
      for (const controller of activeControllers) {
        controller.abort()
      }
      activeControllers.clear()
      removeHandlers()
    }
  }
}
