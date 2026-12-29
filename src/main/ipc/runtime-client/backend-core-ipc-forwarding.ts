import { noteWindowSessionSaveUnchangedIfLoaded } from '../../browser/extensions/browser-extension-runtime-hooks'
import { unloadedPageIds } from '../../browser/extensions/tabs-and-windows/browser-extension-unloaded-pages'
import { isOutdatedMovePage } from './backend-wsl-move-windows'
import { WSL_MOVE_CALLS, WSL_HOST_HANDLER_CHANNELS } from '#shared/backend/backend-wsl-ipc-channels'
import { STAR_NAG_IPC_CHANNELS } from '#shared/feature-education/star-nag/star-nag-channels'
import { admitResourceView } from './backend-resource-view'
import { BACKEND_EMULATOR_INVOKES } from '#shared/backend/backend-emulator-ipc-channels'
import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import { BACKEND_EPHEMERAL_VM_WRITES } from '#shared/backend/backend-ephemeral-vm-ipc-channels'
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
import { BACKEND_PLUGIN_WRITES } from '#shared/backend/backend-plugin-ipc-channels'
import { BACKEND_FILESYSTEM_UNINTERRUPTED_WRITE_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_RENDERER_NOTIFY_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  type BackendCoreIpcInvokeChannel,
  type BackendCoreIpcNotifyChannel
} from '../../../shared/backend/backend-runtime-contract'
import { HOST_COPY } from '#shared/host-copy/host-copy'
import { PR_REFRESH_BACKEND_INCARNATION } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { coreIpcError, SPEECH_IPC_CHANNELS } from '#shared/backend/backend-document-ipc'
import { ORCA_UNINSTALL_IPC_CHANNELS } from '#shared/uninstall/orca-uninstall-types'
import { isRepeatableRead } from './backend-repeatable-reads'
import {
  isFullAppWindowKind,
  mainWindowWebContents,
  windowOfSender
} from '../../window/app-window-registry'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'
import { isFullTrustRendererSender } from '../renderer-requests/main-renderer-sender-trust'
import { tagAgentStatusSnapshotForSender } from './backend-agent-status-routing'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'
import { worktreeSenderWindow } from './backend-worktree-visibility'

export { tagAgentStatusSnapshotForSender }

export type BackendCoreIpcForwarder = {
  register(): void
  dispose(): void
  invoke(
    channel: BackendCoreIpcInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[]
  ): Promise<unknown>
  listRepos(event: IpcMainInvokeEvent): Promise<unknown>
}

const UNINTERRUPTED_WRITE_CHANNELS = new Set<string>([
  ...BACKEND_EPHEMERAL_VM_WRITES,
  ...BACKEND_FILESYSTEM_UNINTERRUPTED_WRITE_CHANNELS,
  ...BACKEND_PLUGIN_WRITES
])
const FULL_TRUST_IPC_CHANNELS = new Set<string>([
  ...WSL_HOST_HANDLER_CHANNELS,
  ...WSL_MOVE_CALLS,
  ...ORCA_UNINSTALL_IPC_CHANNELS,
  ...BACKEND_EMULATOR_INVOKES,
  ...STAR_NAG_IPC_CHANNELS,
  ...BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS,
  ...BACKEND_LIMITS_IPC_INVOKE_CHANNELS,
  ...SPEECH_IPC_CHANNELS,
  'slackHandOff:redeem'
])

function isWindowVisible(sender: WebContents): boolean {
  const window = BrowserWindow.fromWebContents(sender)
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized())
}

function createThreadsViewTracker() {
  const viewed = new WeakMap<WebContents, Promise<boolean>>()
  return (sender: WebContents, props: unknown, send: () => Promise<unknown>) => {
    if (!isTrustedBrowserRenderer(sender) || (props != null && typeof props !== 'object')) {
      return false
    }
    const previous = viewed.get(sender)
    if (previous) {
      return previous
    }
    // Only an explicit refusal is safe to retry. A lost reply can follow a recorded view.
    const view = send().then(
      (recorded) => {
        if (recorded === false) {
          viewed.delete(sender)
        }
        return recorded === true
      },
      () => false
    )
    viewed.set(sender, view)
    return view
  }
}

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

/** Forwards core desktop IPC channels from Electron main to the backend utility process. */
export function createBackendCoreIpcForwarder(
  backend: BackendRuntimeControlClient,
  options: {
    trackSender: (sender: WebContents) => void
    getBackendIncarnation: () => string | null
    noteAiVaultScanProgress?: (scanKey: string, active: boolean) => void
  }
): BackendCoreIpcForwarder {
  const activeControllers = new Set<AbortController>()
  const trackThreadsView = createThreadsViewTracker()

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
    if (channel === 'telemetry:track') {
      const threads = args[0] === 'unified_sidebar_threads_viewed'
      if ((threads || args[0] === 'agent_dashboard_active') && !isWindowVisible(event.sender)) {
        return false
      }
      if (threads) {
        return trackThreadsView(event.sender, args[1], () =>
          options.getBackendIncarnation()
            ? sendInvocation(channel, event, args, resolveCoreSenderWindow(event.sender, channel))
            : Promise.resolve(false)
        )
      }
    }
    if (
      (FULL_TRUST_IPC_CHANNELS.has(channel) || channel.startsWith('app:bunAotRuntime:')) &&
      !isFullTrustRendererSender(event.sender)
    ) {
      throw new Error(`Core IPC call (${channel}) requires a full Orca window`)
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
    return sendInvocation(channel, event, args, senderWindow)
  }

  const sendInvocation = async (
    channel: BackendCoreIpcInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[],
    senderWindow: ReturnType<typeof resolveCoreSenderWindow>
  ): Promise<unknown> => {
    const resourceView =
      channel === 'memory:getSnapshot' && admitResourceView(event.sender, args[0])
    if (channel === 'wslMove:recordStoreRewritten' && senderWindow?.kind === 'main') {
      event.sender.session.flushStorageData()
    }
    options.trackSender(event.sender)
    const provision: BackendRpcDispatch | undefined =
      channel === 'ephemeralVm:provision' ? {} : undefined
    const controller = new AbortController()
    activeControllers.add(controller)
    // User file mutations must finish once accepted even if the issuing window closes or reloads.
    const lifetime = UNINTERRUPTED_WRITE_CHANNELS.has(channel)
      ? null
      : abortWhenRendererGone(event.sender)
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
        provision && { dispatch: provision }
      )
      if (
        channel === 'session:set' ||
        channel === 'session:patch' ||
        channel === 'session:patch-entries'
      ) {
        const status =
          result && typeof result === 'object' && 'status' in result ? result.status : result
        if (unloadedPageIds.size && (status === 'unchanged' || status === 'applied')) {
          noteWindowSessionSaveUnchangedIfLoaded(typeof args[1] === 'string' ? args[1] : null)
        }
        if (channel === 'session:patch' && typeof result === 'string') {
          return
        }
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
      throw provision && !provision.sent ? error : coreIpcError(error)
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
    if (!isCurrentRenderer(event)) {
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
