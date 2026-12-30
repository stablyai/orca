import type { RuntimeApi } from './runtime-api'
import { isDocumentRuntimeMethod } from '#shared/rpc-contract/document-runtime-methods'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD
} from '#shared/backend/backend-document-ipc'
import type {
  RendererStatusPublication,
  RendererStatusAck
} from '../../../shared/agent-status/renderer-status-publication'
import { documentIpcEnabled } from '../../usage/backend-port-client'
import { callRuntime, subscribeRuntime } from '../../runtime/direct-runtime'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { ClientHostedBrowserRowsEvent } from '../../../shared/browser/client-hosting/client-hosted-browser-rows'
import type { SidebarInputsChangedEvent } from '../../../shared/sidebar-list/feed/sidebar-inputs-feed-contract'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeStatus,
  RuntimeSyncWindowGraphResult,
  RuntimeTerminalDriverState
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeEnvironmentSubscriptionHandle } from '../../runtime/runtime-environment-subscriptions'
import type { PreloadApi } from '../../api-types'

export const runtimeApi = {
  syncAgentStatus: (batch: RendererStatusPublication): Promise<RendererStatusAck> =>
    ipcRenderer.invoke('runtime:syncAgentStatus', batch),
  syncWindowGraph: (graph: RuntimeRendererSyncWindowGraph): Promise<RuntimeSyncWindowGraphResult> =>
    ipcRenderer.invoke('runtime:syncWindowGraph', graph),
  getStatus: (): Promise<RuntimeStatus> => ipcRenderer.invoke('runtime:getStatus'),
  call: (args: {
    method: string
    params?: unknown
    orchestration?: { contractVersion: number; requestId: string }
  }): Promise<RuntimeRpcResponse<unknown>> =>
    documentIpcEnabled && isDocumentRuntimeMethod(BACKEND_RUNTIME_CALL_METHOD, args.method)
      ? callRuntime(args)
      : ipcRenderer.invoke('runtime:call', args),
  subscribe: async (
    args: { method: string; params?: unknown },
    callback: (response: RuntimeRpcResponse<unknown>) => void
  ): Promise<RuntimeEnvironmentSubscriptionHandle> => {
    const subscriptionId = `desktop-${crypto.randomUUID()}`
    if (
      documentIpcEnabled &&
      isDocumentRuntimeMethod(BACKEND_RUNTIME_SUBSCRIBE_METHOD, args.method)
    ) {
      return subscribeRuntime(subscriptionId, args, callback)
    }
    const channel = `runtime:subscription:${subscriptionId}`
    const listener = (_event: Electron.IpcRendererEvent, response: RuntimeRpcResponse<unknown>) =>
      callback(response)
    ipcRenderer.on(channel, listener)
    try {
      await ipcRenderer.invoke('runtime:subscribe', { subscriptionId, ...args })
    } catch (error) {
      ipcRenderer.removeListener(channel, listener)
      throw error
    }
    return {
      unsubscribe: () => {
        ipcRenderer.removeListener(channel, listener)
        ipcRenderer.send('runtime:unsubscribe', { subscriptionId })
      },
      sendBinary: () => {
        throw new Error('Local runtime subscriptions do not accept binary input')
      }
    }
  },
  getTerminalFitOverrides: (): Promise<
    { ptyId: string; mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }[]
  > => ipcRenderer.invoke('runtime:getTerminalFitOverrides'),
  getTerminalDrivers: (): Promise<
    {
      ptyId: string
      driver: RuntimeTerminalDriverState
    }[]
  > => ipcRenderer.invoke('runtime:getTerminalDrivers'),
  getBrowserDrivers: (): Promise<
    {
      browserPageId: string
      driver: RuntimeTerminalDriverState
    }[]
  > => ipcRenderer.invoke('runtime:getBrowserDrivers'),
  getBrowserRemoteViewerPages: (): Promise<string[]> =>
    ipcRenderer.invoke('runtime:getBrowserRemoteViewerPages'),
  getClientHostedBrowserRows: (): Promise<ClientHostedBrowserRowsEvent[]> =>
    ipcRenderer.invoke('runtime:getClientHostedBrowserRows'),
  restoreTerminalFit: (ptyId: string): Promise<{ restored: boolean }> =>
    ipcRenderer.invoke('runtime:restoreTerminalFit', { ptyId }),
  reclaimBrowserForDesktop: (browserPageId: string): Promise<{ reclaimed: boolean }> =>
    ipcRenderer.invoke('runtime:reclaimBrowserForDesktop', { browserPageId }),
  onTerminalFitOverrideChanged: (
    callback: (event: {
      ptyId: string
      mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit'
      cols: number
      rows: number
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        ptyId: string
        mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit'
        cols: number
        rows: number
      }
    ) => callback(data)
    return subscribeToIpc('runtime:terminalFitOverrideChanged', listener)
  },
  onTerminalDriverChanged: (
    callback: (event: { ptyId: string; driver: RuntimeTerminalDriverState }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        ptyId: string
        driver: RuntimeTerminalDriverState
      }
    ) => callback(data)
    return subscribeToIpc('runtime:terminalDriverChanged', listener)
  },
  onPipelineTrustRequested: (
    callback: Parameters<NonNullable<RuntimeApi['runtime']['onPipelineTrustRequested']>>[0]
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: Parameters<typeof callback>[0]
    ): void => callback(payload)
    ipcRenderer.on('runtime:pipelineTrustRequested', listener)
    return () => ipcRenderer.removeListener('runtime:pipelineTrustRequested', listener)
  },
  onPipelineGateRequested: (
    callback: Parameters<NonNullable<RuntimeApi['runtime']['onPipelineGateRequested']>>[0]
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: Parameters<typeof callback>[0]
    ): void => callback(payload)
    ipcRenderer.on('runtime:pipelineGateRequested', listener)
    return () => ipcRenderer.removeListener('runtime:pipelineGateRequested', listener)
  },
  onNativeChatLaunchDraftResolved: (
    callback: (event: { tabId: string; text: string; createdAt: number }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { tabId: string; text: string; createdAt: number }
    ) => callback(data)
    return subscribeToIpc('runtime:nativeChatLaunchDraftResolved', listener)
  },
  onBrowserDriverChanged: (
    callback: (event: { browserPageId: string; driver: RuntimeTerminalDriverState }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        driver: RuntimeTerminalDriverState
      }
    ) => callback(data)
    return subscribeToIpc('runtime:browserDriverChanged', listener)
  },
  onBrowserRemoteViewersChanged: (
    callback: (event: { browserPageId: string; hasRemoteViewers: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        hasRemoteViewers: boolean
      }
    ) => callback(data)
    return subscribeToIpc('runtime:browserRemoteViewersChanged', listener)
  },
  onClientHostedBrowserRowsChanged: (
    callback: (event: ClientHostedBrowserRowsEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: ClientHostedBrowserRowsEvent) =>
      callback(data)
    return subscribeToIpc('runtime:clientHostedBrowserRowsChanged', listener)
  },
  onSidebarInputsChanged: (callback: (event: SidebarInputsChangedEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SidebarInputsChangedEvent) =>
      callback(data)
    return subscribeToIpc('runtime:sidebarInputsChanged', listener)
  },
  onOrchestrationSessionWorkersChanged: (
    callback: (event: { sessionId: string }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { sessionId: string }) =>
      callback(data)
    return subscribeToIpc('runtime:orchestrationSessionWorkersChanged', listener)
  },
  onPeerMailReturned: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('runtime:peerMailReturned', listener)
  },
  onMcpServersChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('runtime:mcpServersChanged', listener)
  }
} satisfies PreloadApi['runtime']
