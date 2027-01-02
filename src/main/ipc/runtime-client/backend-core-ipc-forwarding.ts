import { isOutdatedMovePage } from './backend-wsl-move-windows'
import { WSL_MOVE_CALLS, WSL_HOST_HANDLER_CHANNELS } from '#shared/backend/backend-wsl-ipc-channels'
import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import { isBackendUnavailable } from '../../backend-desktop/backend-supervisor-state'
import { BUN_AOT_RUNTIME_PROGRESS_CHANNEL } from '#shared/runtime/bun-aot-runtime-contract'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { admitResourceView } from './backend-resource-view'
import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  isBackendRuntimeControlInvokeChannel
} from '../../../shared/backend/backend-control-lane'
import { BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS } from '#shared/backend/backend-accounts-ipc-channels'
import { BACKEND_LIMITS_IPC_INVOKE_CHANNELS } from '#shared/backend/backend-limits-ipc-channels'
import { UNINTERRUPTED_WRITE_CHANNELS } from '#shared/backend/backend-runtime-ipc-channels'
import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_RENDERER_NOTIFY_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  type BackendCoreIpcInvokeChannel,
  type BackendCoreIpcNotifyChannel
} from '../../../shared/backend/backend-runtime-contract'
import { HOST_COPY } from '#shared/host-copy/host-copy'
import { PR_REFRESH_BACKEND_INCARNATION } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import {
  BACKEND_OUTCOME_UNKNOWN_MESSAGE,
  coreIpcError,
  lostAnswerReply
} from '#shared/backend/backend-document-ipc'
import {
  answersLossAsValue,
  canSendAgain,
  isPersonsAct,
  isRepeatableRead,
  mayHaveBeenDone
} from './backend-repeatable-reads'
import {
  isFullAppWindowKind,
  mainWindowWebContents,
  windowOfSender
} from '../../window/app-window-registry'
import { noteWindowSessionSaveUnchangedIfLoaded } from '../../browser/extensions/browser-extension-runtime-hooks'
import { unloadedPageIds } from '../../browser/extensions/tabs-and-windows/browser-extension-unloaded-pages'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import {
  isFullTrustRendererSender,
  isRegisteredAppWindowSender
} from '../renderer-requests/main-renderer-sender-trust'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'
import { tagAgentStatusSnapshotForSender } from './backend-agent-status-routing'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'
import { worktreeSenderWindow } from './backend-worktree-visibility'

export { tagAgentStatusSnapshotForSender }

export type BackendCoreIpcForwarder = {
  register(): void
  refreshBunRuntimeStatus(incarnation: string): void
  dispose(): void
  invoke(
    channel: BackendCoreIpcInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[]
  ): Promise<unknown>
  listRepos(event: IpcMainInvokeEvent): Promise<unknown>
}

const BUN_RUNTIME_PREFIX = 'app:bunAotRuntime:'
const FULL_TRUST_IPC_CHANNELS = new Set<string>([
  ...WSL_HOST_HANDLER_CHANNELS,
  ...WSL_MOVE_CALLS,
  ...BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS,
  ...BACKEND_LIMITS_IPC_INVOKE_CHANNELS,
  ...BACKEND_CORE_IPC_INVOKE_CHANNELS.filter((channel) => channel.startsWith(BUN_RUNTIME_PREFIX)),
  'fs:writeFile',
  'fs:writeFileBytes',
  'fs:deletePath',
  'plugins:install',
  'plugins:consent',
  'plugins:setEnabled',
  'plugins:resolveGitSource'
])

function skipOutdatedMoveWrite(channel: BackendCoreIpcInvokeChannel, sender: WebContents): boolean {
  return (
    (channel === 'session:set' ||
      channel === 'session:patch' ||
      channel === 'session:patch-entries' ||
      channel === 'ui:set' ||
      channel === 'ui:patchActivityMarks' ||
      channel === 'session:save-pure-client-desktop-overlay') &&
    isOutdatedMovePage(sender.id)
  )
}

function resolveCoreSenderWindow(sender: WebContents, channel: BackendCoreIpcInvokeChannel) {
  if (channel.startsWith('worktrees:')) {
    return worktreeSenderWindow(sender)
  }
  const entry = windowOfSender(sender)
  if (entry?.trust !== 'full' || !isFullAppWindowKind(entry.kind)) {
    return undefined
  }
  const windowId =
    typeof entry.window.id === 'number' && entry.window.id > 0 ? entry.window.id : undefined
  return {
    kind: entry.kind,
    windowKey: entry.windowKey,
    ...(windowId !== undefined ? { windowId } : {})
  }
}

function sessionSaveResult(
  channel: BackendCoreIpcInvokeChannel,
  args: unknown[],
  result: unknown
): unknown {
  if (result && typeof result === 'object' && 'pendingSavedTabs' in result) {
    return channel === 'session:patch' ? undefined : result.pendingSavedTabs
  }
  const status = result && typeof result === 'object' && 'status' in result ? result.status : result
  if (unloadedPageIds.size && (status === 'unchanged' || status === 'applied')) {
    noteWindowSessionSaveUnchangedIfLoaded(typeof args[1] === 'string' ? args[1] : null)
  }
  if (channel === 'session:patch' && typeof result === 'string') {
    return
  }
  return result
}

/** Forwards core desktop IPC channels from Electron main to the backend utility process. */
export function createBackendCoreIpcForwarder(
  backend: BackendRuntimeControlClient,
  options: {
    trackSender: (sender: WebContents) => void
    getBackendIncarnation: () => string | null
    noteAiVaultScanProgress?: (scanKey: string, active: boolean) => void
  }
): BackendCoreIpcForwarder {
  // Undefined until the first request. Null means the window asked during an outage.
  let runtimeStatusOwner: string | null | undefined
  const threadViews = new WeakMap<WebContents, Promise<unknown>>()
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
    if (FULL_TRUST_IPC_CHANNELS.has(channel) && !isFullTrustRendererSender(event.sender)) {
      throw new Error(`Core IPC call (${channel}) requires a full Orca window`)
    }
    if (!isRegisteredAppWindowSender(event.sender)) {
      throw new Error(`Core IPC call (${channel}) requires a registered Orca window`)
    }
    if (skipOutdatedMoveWrite(channel, event.sender)) {
      return channel.startsWith('session:') ? { status: 'skipped' } : undefined
    }
    if (channel === 'telemetry:countOpen' && !isTrustedBrowserRenderer(event.sender)) {
      return
    }
    if (
      channel === 'telemetry:assignBrowserExtensionsBanner' &&
      !isTrustedBrowserRenderer(event.sender)
    ) {
      return { status: 'not_ready' }
    }
    const threadsViewed =
      channel === 'telemetry:track' && args[0] === 'unified_sidebar_threads_viewed'
    if (threadsViewed || (channel === 'telemetry:track' && args[0] === 'agent_dashboard_active')) {
      if (threadsViewed && !isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) {
        return false
      }
    }
    if (channel === 'workspacePorts:kill') {
      const request = args[0]
      // In backend mode the backend's process.pid check only protects itself, not Electron main.
      if (
        typeof request === 'object' &&
        request !== null &&
        'pid' in request &&
        request.pid === process.pid
      ) {
        return {
          ok: false,
          reason: HOST_COPY.workspacePortCannotStopSelf,
          reasonCode: 'workspacePortCannotStopSelf'
        }
      }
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
    if (!threadsViewed) {
      return sendInvoke(channel, event, args, UNINTERRUPTED_WRITE_CHANNELS.has(channel))
    }
    // A view belongs to the WebContents across navigations, including an outstanding reply.
    let previous = threadViews.get(event.sender)
    while (previous) {
      if ((await previous.catch(() => false)) === true) {
        return true
      }
      if (!isCurrentRenderer(event)) {
        return false
      }
      previous = threadViews.get(event.sender)
    }
    const pending = sendInvoke(channel, event, args, true)
    threadViews.set(event.sender, pending)
    let recorded = false
    try {
      recorded = (await pending) === true
      return recorded
    } finally {
      if (!recorded) {
        threadViews.delete(event.sender)
      }
    }
  }

  const sendInvoke = async (
    channel: BackendCoreIpcInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[],
    surviveReload: boolean
  ): Promise<unknown> => {
    const resourceView =
      channel === 'memory:getSnapshot' && admitResourceView(event.sender, args[0])
    const senderWindow = resolveCoreSenderWindow(event.sender, channel)
    if (
      channel === 'mobile:repairWindowsFirewall' &&
      (!senderWindow || !event.senderFrame || event.sender.getType() !== 'window')
    ) {
      return { ok: false, reason: 'unsupported' }
    }
    // A sender can outlive its window registration. Never reuse earlier trust for deletion.
    if (
      (channel === 'orcaProfiles:accountDeletionPreview' ||
        channel === 'orcaProfiles:accountDeletionStart') &&
      (!senderWindow || !event.senderFrame || event.sender.getType() !== 'window')
    ) {
      return {
        status: 'failed',
        error: 'unauthorized_sender',
        ...(channel === 'orcaProfiles:accountDeletionStart' && { errorCode: 'unauthorized_sender' })
      }
    }
    if (channel === 'app:bunAotRuntime:getStatus') {
      runtimeStatusOwner = options.getBackendIncarnation()
    }
    if (channel === 'wslMove:recordStoreRewritten' && senderWindow?.kind === 'main') {
      event.sender.session.flushStorageData()
    }
    options.trackSender(event.sender)
    const dispatch: BackendRpcDispatch = {}
    const controller = new AbortController()
    activeControllers.add(controller)
    const lifetime = surviveReload ? null : abortWhenRendererGone(event.sender)
    const abortCall = (): void => controller.abort()
    lifetime?.signal.addEventListener('abort', abortCall, { once: true })
    try {
      if (channel === 'runtimeEnvironments:retryConnectionsNow') {
        const { reverifyStartedBrowserWebRtcPolicies } =
          await import('../../browser/hub/browser-hub-loader')
        reverifyStartedBrowserWebRtcPolicies()
      }
      const send = isRepeatableRead(channel, args)
        ? backend.readRuntimeControl
        : backend.callRuntimeControl
      const result = await send(
        isBackendRuntimeControlInvokeChannel(channel)
          ? BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
          : BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        {
          channel,
          args,
          senderId: event.sender.id,
          ...(senderWindow && { senderWindow })
        },
        controller.signal,
        {
          dispatch,
          holdUntilBack: isPersonsAct(channel),
          sendAgain: canSendAgain(channel)
        }
      )
      if (
        channel === 'session:set' ||
        channel === 'session:patch' ||
        channel === 'session:patch-entries'
      ) {
        return sessionSaveResult(channel, args, result)
      }
      if (channel === 'aiVault:getScanProgress' && typeof args[0] === 'string') {
        options.noteAiVaultScanProgress?.(args[0], result !== null && result !== undefined)
      }
      if (channel === 'agentStatus:getSnapshot' && Array.isArray(result)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Array.isArray guards it and the getSnapshot handler returns AgentStatusIpcPayload[].
        return tagAgentStatusSnapshotForSender(result as AgentStatusIpcPayload[], event.sender)
      }
      return result
    } catch (error) {
      if (resourceView) {
        return null
      }
      if (
        dispatch.sent &&
        (channel === 'fs:writeFile' || channel === 'fs:writeFileBytes') &&
        isBackendUnavailable(error) &&
        !('code' in error) &&
        !controller.signal.aborted &&
        isCurrentRenderer(event)
      ) {
        const { confirmInterruptedEditorSave } = await import('./backend-interrupted-editor-save')
        if (await confirmInterruptedEditorSave(backend, channel, args[0], controller.signal)) {
          return { ok: true }
        }
      }
      if (
        dispatch.sent &&
        isBackendUnavailable(error) &&
        !('code' in error) &&
        mayHaveBeenDone(channel, args[0])
      ) {
        if (answersLossAsValue(channel)) {
          return lostAnswerReply
        }
        throw new Error(BACKEND_OUTCOME_UNKNOWN_MESSAGE)
      }
      // Only a provision posted to the core may have allocated provider resources.
      if (
        channel === 'ephemeralVm:provision' &&
        !dispatch.sent &&
        isBackendUnavailable(error) &&
        !('code' in error)
      ) {
        return { ok: false, error: error.message, stderr: '', stdout: '' }
      }
      throw coreIpcError(error)
    } finally {
      activeControllers.delete(controller)
      lifetime?.signal.removeEventListener('abort', abortCall)
      lifetime?.dispose()
    }
  }

  const forwardNotify = (
    channel: BackendCoreIpcNotifyChannel,
    event: IpcMainEvent,
    args: unknown[]
  ): void => {
    if (!isCurrentRenderer(event) || !isRegisteredAppWindowSender(event.sender)) {
      return
    }
    if (channel === 'agentStatus:listVerdicts' && event.sender !== mainWindowWebContents()) {
      return
    }
    options.trackSender(event.sender)
    const lifetime = channel === 'nativeChat:subscribe' ? abortWhenRendererGone(event.sender) : null
    void backend
      .callRuntimeControl(
        BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
        {
          channel,
          args,
          senderId: event.sender.id
        },
        undefined,
        lifetime ? { waitSignal: lifetime.signal } : undefined
      )
      .catch(() => {})
      .finally(() => {
        lifetime?.dispose()
      })
  }

  const removeHandlers = (): void => {
    ipcMain.removeHandler(PR_REFRESH_BACKEND_INCARNATION)
    for (const channel of BACKEND_CORE_IPC_INVOKE_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
    for (const channel of BACKEND_RENDERER_NOTIFY_CHANNELS) {
      ipcMain.removeAllListeners(channel)
    }
  }

  return {
    invoke: (channel, event, args) => forwardInvoke(channel, event, args),
    listRepos: (event) => forwardInvoke('repos:list', event, []),
    refreshBunRuntimeStatus(incarnation) {
      if (runtimeStatusOwner === undefined || runtimeStatusOwner === incarnation) {
        return
      }
      runtimeStatusOwner = incarnation
      void backend
        .callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
          channel: 'app:bunAotRuntime:getStatus',
          senderId: 0,
          args: []
        })
        .then((status) => {
          if (options.getBackendIncarnation() === incarnation) {
            sendToAllFullWindows(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, status)
          }
        })
        .catch((error) => console.warn('[runtime] Could not refresh status', error))
    },
    register(): void {
      removeHandlers()
      ipcMain.handle(PR_REFRESH_BACKEND_INCARNATION, (event) =>
        isCurrentRenderer(event) ? options.getBackendIncarnation() : null
      )
      for (const channel of BACKEND_CORE_IPC_INVOKE_CHANNELS) {
        ipcMain.handle(channel, (event, ...args: unknown[]) => forwardInvoke(channel, event, args))
      }
      for (const channel of BACKEND_RENDERER_NOTIFY_CHANNELS) {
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
