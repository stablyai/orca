import { worktreeSenderWindow } from './backend-worktree-visibility'
import { windowOfSender } from '../../window/app-window-registry'
import { sendToAllFullWindows, sendToSenderWindow } from '../../window/app-window-routing'
import { BrowserWindow, ipcMain, webContents, type WebContents } from 'electron'
import {
  isCatalogBroadcast,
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
} from '../../../shared/backend/backend-runtime-contract'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import { handleDesktopHostAction } from './backend-desktop-host-actions'
import { electronPRRefreshRenderer } from '../../host/electron-pr-refresh-renderer'
import {
  broadcastGitHubWorkItemMutation,
  parseGitHubWorkItemMutation
} from '../source-control/github-work-item-mutation-events'
import { routeAgentStatusHostSend } from './backend-core-ipc-forwarding'
import { DesktopRuntimeSenderLifecycle } from './desktop-runtime-sender-lifecycle'

export type BackendRuntimeControlClient = {
  callRuntimeControl(
    method: string,
    params: unknown,
    signal?: AbortSignal,
    options?: { idleExempt?: boolean }
  ): Promise<unknown>
}

export type BackendRuntimeForwarder = {
  register(): void
  onCatalogConnectionChanged(connected: boolean): boolean
  handleRuntimeControl(method: string, params: unknown): Promise<unknown>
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

const SENDER_ONLY_HOST_SEND_CHANNELS = new Set([
  'ownership:createdElsewhere',
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress'
])

/**
 * Forwards renderer `runtime:call`, `runtime:subscribe`, and `runtime:unsubscribe` IPC channels
 * to the backend utility process with zero replay and a single `backend_unavailable` error contract.
 */
export function createBackendRuntimeForwarder(
  backend: BackendRuntimeControlClient,
  onJiraGrants?: (grants: JiraImageGrantSnapshot[]) => void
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
  const senders = new DesktopRuntimeSenderLifecycle(
    { cleanupSubscriptionsForConnection: () => {} },
    (connectionId, senderId) => {
      void backend
        .callRuntimeControl(BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD, { connectionId, senderId })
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
          try {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private backend control peer returns the RpcDispatcher's RuntimeRpcResponse directly.
            return (await backend.callRuntimeControl(BACKEND_RUNTIME_CALL_METHOD, {
              method: args.method,
              params: args.params,
              connectionId: senders.connectionIdFor(event.sender),
              windowKey: windowOfSender(event.sender)?.windowKey,
              ...(args.orchestration ? { orchestration: args.orchestration } : {})
            })) as RuntimeRpcResponse<unknown>
          } catch {
            return backendRuntimeUnavailableResponse('desktop-ipc', disconnectedMessage)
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
                subscriptionId,
                windowKey,
                method: args.method,
                params: args.params,
                connectionId
              },
              controller.signal,
              { idleExempt: true }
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

    async handleRuntimeControl(method: string, params: unknown): Promise<unknown> {
      if (method === BACKEND_RUNTIME_CORE_IPC_HOST_METHOD) {
        const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
        if (parsed.op !== 'send') {
          return handleDesktopHostAction(parsed, onJiraGrants)
        }
        if (parsed.channel === 'gh:prRefreshEvent') {
          const rawEvent = parsed.args[0]
          let eventToSend = rawEvent
          if (
            typeof rawEvent === 'object' &&
            rawEvent !== null &&
            'sequence' in rawEvent &&
            typeof rawEvent.sequence === 'number' &&
            Number.isFinite(rawEvent.sequence)
          ) {
            const sequence = prRefreshSequenceOffset + rawEvent.sequence
            highestPrRefreshSequence = Math.max(highestPrRefreshSequence, sequence)
            eventToSend = { ...rawEvent, sequence }
          }
          electronPRRefreshRenderer.sendToTrustedUI(parsed.channel, eventToSend)
          return null
        }
        if (parsed.channel === 'gh:workItemMutated') {
          const mutation = parseGitHubWorkItemMutation(parsed.args[0])
          if (mutation) {
            broadcastGitHubWorkItemMutation(mutation, parsed.senderId ?? undefined)
          }
          return null
        }
        if (isCatalogBroadcast(parsed.channel)) {
          sendToAllFullWindows(parsed.channel, ...parsed.args)
          return null
        }
        if (routeAgentStatusHostSend(parsed.channel, parsed.args)) {
          return null
        }
        if (parsed.channel === 'aiVault:scanProgress') {
          const update = parsed.args[0]
          if (
            typeof update === 'object' &&
            update !== null &&
            'scanKey' in update &&
            typeof update.scanKey === 'string' &&
            'progress' in update
          ) {
            noteAiVaultScanProgress(update.scanKey, update.progress !== null)
          }
        }
        if (parsed.senderId !== null) {
          const target = webContents.fromId(parsed.senderId)
          if (target) {
            sendToSenderWindow(target, parsed.channel, ...parsed.args)
          }
        } else if (!SENDER_ONLY_HOST_SEND_CHANNELS.has(parsed.channel)) {
          broadcastToWindows(parsed.channel, parsed.args)
        }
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
