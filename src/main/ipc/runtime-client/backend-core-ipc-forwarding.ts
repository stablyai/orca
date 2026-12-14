import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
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
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import { mainWindowWebContents } from '../../window/app-window-registry'
import type { AgentStatusClearIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentAwakeLeaseHostMessage,
  AgentStatusWindowPush
} from '../../agent-hooks/window/agent-status-window-push'
import { recordCoalescedCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { mainProcessState as state } from '../../startup/main-process-state'
import {
  deliverAgentStatusClear,
  deliverAgentStatusWindowPush,
  tagAgentStatusSnapshotForSender
} from '../../startup/main-window/main-window-agent-status'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { broadcastWhenWslDistroRunning } from '../preflight/preflight-wsl-refusal-retry'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendCoreIpcForwarder = { register(): void; dispose(): void }

const PORT_DISCONNECTED_MESSAGE = 'Orca disconnected. Try again after it reconnects.'

function maybeBroadcastWslRetry(result: unknown, arg: unknown): void {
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
    broadcastWhenWslDistroRunning(result.refusedWslDistro, `issue-command:${arg.repoId}`)
  }
}

const FULL_WINDOW_AGENT_STATUS_CHANNELS = new Set([
  'agentStatus:migrationUnsupported',
  'agentStatus:migrationUnsupportedClear',
  'agentStatus:legacyWorkerTerminalRecovery',
  'agentStatus:restartOffersChanged'
])

/** Route backend `runtime-ipc.host` agentStatus channels into main's window/title/awake/breadcrumb targets. */
export function routeAgentStatusHostSend(channel: string, args: unknown[]): boolean {
  if (
    channel === 'agentStatus:set' &&
    args[0] &&
    typeof args[0] === 'object' &&
    'kind' in args[0]
  ) {
    deliverAgentStatusWindowPush(args[0] as AgentStatusWindowPush, {
      driveSyntheticTitle: true,
      onRecordAgentState: (agentType, status) =>
        recordCoalescedCrashBreadcrumb({
          name: 'agent_state_changed',
          data: { agentType, state: status },
          coalesceKey: `agent:${agentType}:${status}`,
          minIntervalMs: 30_000
        })
    })
    return true
  }
  if (channel === 'agentStatus:clear') {
    if (args[0] && typeof args[0] === 'object') {
      deliverAgentStatusClear(args[0] as AgentStatusClearIpcPayload, { stopSyntheticTitle: true })
    }
    return true
  }
  if (FULL_WINDOW_AGENT_STATUS_CHANNELS.has(channel)) {
    sendToAllFullWindows(channel, args[0] ?? {})
    return true
  }
  if (channel === 'agentStatus:awakeLease') {
    const lease = args[0] as AgentAwakeLeaseHostMessage | undefined
    if (lease?.op === 'update') {
      state.agentAwakeService?.updateStatus(lease.paneKey, lease.status)
    } else if (lease?.op === 'freshness') {
      state.agentAwakeService?.observeStatusFreshness(lease.status)
    }
    return true
  }
  return channel === 'agentStatus:set'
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
      if (channel === 'hooks:readIssueCommand') {
        maybeBroadcastWslRetry(result, args[0])
      }
      if (channel === 'agentStatus:getSnapshot' && Array.isArray(result)) {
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
