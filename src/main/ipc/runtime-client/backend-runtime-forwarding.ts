import { worktreeSenderWindow } from './backend-worktree-visibility'
import { windowOfSender } from '../../window/app-window-registry'
import { sendToAllFullWindows, sendToSenderWindow } from '../../window/app-window-routing'
import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeStreamEventParamsSchema,
  backendRuntimeUnavailableResponse,
  type BackendRuntimeCallParams,
  type JiraImageGrantSnapshot
} from '#shared/backend/backend-runtime-contract'
import type { BackendPortRpcCallOptions } from '#shared/backend/backend-port-rpc'
import type { BackendControlCallOptions } from '../../backend-desktop/backend-held-calls'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  BACKEND_OUTCOME_UNKNOWN_CODE,
  BACKEND_OUTCOME_UNKNOWN_MESSAGE
} from '#shared/backend/backend-document-ipc'
import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import {
  backendRoleMessages,
  isBackendUnavailable
} from '../../backend-desktop/backend-supervisor-state'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { canSendAgain, isPersonsAct, mayHaveBeenDone } from './backend-repeatable-reads'
import { isRegisteredAppWindowSender } from '../renderer-requests/main-renderer-sender-trust'
import { handleDesktopHostAction, routeBackendHostSend } from './backend-desktop-host-actions'
import { DesktopRuntimeSenderLifecycle } from '../../window/desktop-runtime-sender-lifecycle'

export type BackendRuntimeControlClient = {
  callRuntimeControl(
    method: string,
    params: unknown,
    signal?: AbortSignal,
    options?: BackendControlCallOptions
  ): Promise<unknown>
  readRuntimeControl(
    method: string,
    params: unknown,
    signal: AbortSignal,
    options?: BackendPortRpcCallOptions
  ): Promise<unknown>
  readonly rendererSenders?: DesktopRuntimeSenderLifecycle
}

export type BackendRuntimeForwarder = {
  register(): void
  onCatalogConnectionChanged(connected: boolean): boolean
  handleRuntimeControl(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
  noteAiVaultScanProgress(scanKey: string, active: boolean): void
  clearActiveAiVaultScanProgress(): void
  advancePRRefreshSequenceEpoch(): void
  trackSender(sender: WebContents): void
  activeStreamCount(): number
  dispose(): void
}

type ActiveStream = {
  sender: WebContents
  controller: AbortController
  deliver: (response: RuntimeRpcResponse<unknown>) => void
}

/**
 * Forwards renderer `runtime:call`, `runtime:subscribe`, and `runtime:unsubscribe` IPC channels
 * to the backend utility process with a single `backend_unavailable` error contract.
 */
export function createBackendRuntimeForwarder(
  backend: BackendRuntimeControlClient,
  onJiraGrants?: (grants: JiraImageGrantSnapshot[]) => void,
  pluginHost?: (action: unknown, signal?: AbortSignal) => Promise<unknown>
): BackendRuntimeForwarder {
  const disconnectedMessage = backendRoleMessages('runtime').disconnected
  let catalogConnected: boolean | undefined
  const activeStreams = new Map<string, ActiveStream>()
  const activeAiVaultScanKeys = new Set<string>()
  let prRefreshSequenceOffset = 0
  let highestPrRefreshSequence = 0
  const noteAiVaultScanProgress = (scanKey: string, active: boolean): void => {
    activeAiVaultScanKeys[active ? 'add' : 'delete'](scanKey)
  }
  const broadcastToWindows = (channel: string, args: unknown[]): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        sendToSenderWindow(window.webContents, channel, ...args)
      }
    }
  }
  const senders =
    backend.rendererSenders ??
    new DesktopRuntimeSenderLifecycle(
      { cleanupForConnection: () => {} },
      (connectionId, senderId) => {
        void backend
          .callRuntimeControl(BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD, {
            connectionId,
            senderId
          })
          .catch(() => {})
      }
    )

  const releaseStream = (
    streamKey: string,
    subscriptionId: string,
    entry: ActiveStream,
    senderSubscriptions: Map<string, AbortController>
  ): void => {
    if (activeStreams.get(streamKey) === entry) {
      activeStreams.delete(streamKey)
    }
    if (senderSubscriptions.get(subscriptionId) === entry.controller) {
      senderSubscriptions.delete(subscriptionId)
    }
  }

  return {
    register(): void {
      ipcMain.removeHandler('runtime:call')
      ipcMain.removeHandler('runtime:subscribe')
      ipcMain.removeAllListeners('runtime:unsubscribe')

      ipcMain.handle(
        'runtime:call',
        async (
          event,
          args: Omit<BackendRuntimeCallParams, 'connectionId' | 'windowKey'>
        ): Promise<RuntimeRpcResponse<unknown>> => {
          if (event.senderFrame !== event.sender.mainFrame) {
            throw new Error('Runtime RPC call must originate from the current main frame')
          }
          if (event.sender.isDestroyed()) {
            return backendRuntimeUnavailableResponse('desktop-ipc', disconnectedMessage)
          }
          if (!isRegisteredAppWindowSender(event.sender)) {
            throw new Error('Runtime RPC call requires a registered Orca window')
          }
          const lifetime = abortWhenRendererGone(event.sender)
          const dispatch: BackendRpcDispatch = {}
          try {
            const params = {
              method: args.method,
              params: args.params,
              senderId: event.sender.id,
              connectionId: senders.connectionIdFor(event.sender),
              windowKey: windowOfSender(event.sender)?.windowKey,
              ...(args.orchestration ? { orchestration: args.orchestration } : {})
            }
            const response =
              args.method === 'session.tabs.listAll' && !args.orchestration
                ? backend.readRuntimeControl(BACKEND_RUNTIME_CALL_METHOD, params, lifetime.signal)
                : backend.callRuntimeControl(BACKEND_RUNTIME_CALL_METHOD, params, undefined, {
                    waitSignal: lifetime.signal,
                    dispatch,
                    holdUntilBack: isPersonsAct(args.method),
                    sendAgain: canSendAgain(args.method, args.params)
                  })
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private backend control peer returns the RpcDispatcher's RuntimeRpcResponse directly.
            return (await response) as RuntimeRpcResponse<unknown>
          } catch (error) {
            return dispatch.sent && isBackendUnavailable(error) && mayHaveBeenDone(args.method)
              ? backendRuntimeUnavailableResponse(
                  'desktop-ipc',
                  BACKEND_OUTCOME_UNKNOWN_MESSAGE,
                  BACKEND_OUTCOME_UNKNOWN_CODE
                )
              : backendRuntimeUnavailableResponse('desktop-ipc', disconnectedMessage)
          } finally {
            lifetime.dispose()
          }
        }
      )

      ipcMain.handle(
        'runtime:subscribe',
        (
          event,
          args: { subscriptionId: string; method: string; params?: unknown }
        ): { subscribed: boolean } => {
          if (event.senderFrame !== event.sender.mainFrame) {
            throw new Error('Runtime subscription must originate from the current main frame')
          }
          if (!isRegisteredAppWindowSender(event.sender)) {
            throw new Error('Runtime subscription requires a registered Orca window')
          }
          const sender = event.sender
          const { subscriptionId } = args
          const windowKey =
            args.method === 'layout.subscribe' ? worktreeSenderWindow(sender).windowKey : undefined
          const senderSubscriptions = senders.subscriptionsFor(sender)
          const connectionId = senders.connectionIdFor(sender)
          const streamKey = `${connectionId}:${subscriptionId}`
          senderSubscriptions.get(subscriptionId)?.abort()
          const controller = new AbortController()
          senderSubscriptions.set(subscriptionId, controller)
          const channel = `runtime:subscription:${subscriptionId}`
          let terminalSent = false
          const deliver = (response: RuntimeRpcResponse<unknown>): void => {
            if (!controller.signal.aborted && !sender.isDestroyed()) {
              if (!response.ok) {
                terminalSent = true
              }
              sender.send(channel, response)
            }
          }
          const entry: ActiveStream = { sender, controller, deliver }
          activeStreams.set(streamKey, entry)
          // Release immediately on abort so a lost or delayed backend cancel reply never leaks.
          controller.signal.addEventListener(
            'abort',
            () => releaseStream(streamKey, subscriptionId, entry, senderSubscriptions),
            { once: true }
          )
          void backend
            .callRuntimeControl(
              BACKEND_RUNTIME_SUBSCRIBE_METHOD,
              {
                senderId: sender.id,
                subscriptionId,
                windowKey,
                method: args.method,
                params: args.params,
                connectionId
              },
              controller.signal,
              { idleExempt: true, holdUntilBack: isPersonsAct(args.method) }
            )
            .catch(() => {
              if (!terminalSent) {
                terminalSent = true
                deliver(backendRuntimeUnavailableResponse(subscriptionId, disconnectedMessage))
              }
            })
            .finally(() => releaseStream(streamKey, subscriptionId, entry, senderSubscriptions))
          return { subscribed: true }
        }
      )

      ipcMain.on('runtime:unsubscribe', (event, args: { subscriptionId: string }) => {
        const senderSubscriptions = senders.existingSubscriptionsFor(event.sender)
        senderSubscriptions?.get(args.subscriptionId)?.abort()
        senderSubscriptions?.delete(args.subscriptionId)
      })
    },

    async handleRuntimeControl(
      method: string,
      params: unknown,
      signal?: AbortSignal
    ): Promise<unknown> {
      if (method === BACKEND_RUNTIME_CORE_IPC_HOST_METHOD) {
        const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
        if (parsed.op === 'plugin') {
          return pluginHost?.(parsed.action, signal)
        }
        if (parsed.op !== 'send') {
          return handleDesktopHostAction(parsed, onJiraGrants, signal)
        }
        if (
          parsed.documentId &&
          (parsed.senderId === null ||
            senders.currentDocumentId(parsed.senderId) !== parsed.documentId)
        ) {
          return null
        }
        routeBackendHostSend(parsed, {
          broadcastToWindows,
          noteAiVaultScanProgress,
          translatePRRefreshEvent: (rawEvent) => {
            if (
              typeof rawEvent === 'object' &&
              rawEvent !== null &&
              'sequence' in rawEvent &&
              typeof rawEvent.sequence === 'number' &&
              Number.isFinite(rawEvent.sequence)
            ) {
              const sequence = prRefreshSequenceOffset + rawEvent.sequence
              highestPrRefreshSequence = Math.max(highestPrRefreshSequence, sequence)
              return { ...rawEvent, sequence }
            }
            return rawEvent
          }
        })
        return null
      }
      if (method !== BACKEND_RUNTIME_STREAM_EVENT_METHOD) {
        throw new Error('This runtime control callback is not supported.')
      }
      const parsed = BackendRuntimeStreamEventParamsSchema.parse(params)
      if ('_keepalive' in parsed.response) {
        return null
      }
      activeStreams.get(`${parsed.connectionId}:${parsed.subscriptionId}`)?.deliver(parsed.response)
      return null
    },

    onCatalogConnectionChanged(connected) {
      const reconnect = connected && catalogConnected === false
      if (connected || catalogConnected !== undefined) {
        catalogConnected = connected
      }
      if (reconnect) {
        sendToAllFullWindows('repos:changed')
        sendToAllFullWindows('bots:changed', {})
        sendToAllFullWindows('automations:changed', {})
      }
      return reconnect
    },
    noteAiVaultScanProgress,

    clearActiveAiVaultScanProgress(): void {
      const keys = Array.from(activeAiVaultScanKeys)
      activeAiVaultScanKeys.clear()
      for (const scanKey of keys) {
        broadcastToWindows('aiVault:scanProgress', [{ scanKey, progress: null }])
      }
    },

    advancePRRefreshSequenceEpoch(): void {
      prRefreshSequenceOffset = highestPrRefreshSequence
    },

    trackSender(sender: WebContents): void {
      senders.connectionIdFor(sender)
    },

    activeStreamCount(): number {
      return activeStreams.size
    },

    dispose(): void {
      for (const entry of Array.from(activeStreams.values())) {
        entry.controller.abort()
      }
      activeStreams.clear()
      activeAiVaultScanKeys.clear()
      ipcMain.removeHandler('runtime:call')
      ipcMain.removeHandler('runtime:subscribe')
      ipcMain.removeAllListeners('runtime:unsubscribe')
    }
  }
}
