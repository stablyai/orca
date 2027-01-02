import { pairedTeammateView } from './paired-teammate-view'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import {
  backendUsageTransport,
  documentIpcEnabled,
  serverPreviewEnabled,
  invokeDirect,
  onStream,
  sendStream,
  unsubscribeStream
} from '../../usage/backend-port-client'
import type { RelayedWslHostMachine } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  RUNTIME_HOST_STATUS_CHANNEL,
  type RuntimeHostStatusSnapshot
} from '../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  PAIRING_VERIFICATION_CANCEL_CHANNEL,
  PAIRING_VERIFICATION_STAGE_CHANNEL,
  type PairingVerificationCancelResult,
  type PairingVerificationStageEvent,
  type VerifyAndAddRuntimeEnvironmentResult
} from '../../../shared/remote-runtime/pairing/remote-pairing-verification'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  PublicKnownRuntimeEnvironment,
  RuntimeEnvironmentRemoval
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RemoteRuntimeSharedConnectionDiagnostics } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type {
  BrowserClientHostLostEvent,
  BrowserClientHostViewerChangedEvent
} from '../../../shared/browser/client-hosting/browser-client-host-placement'

// Keep preload Zod-free; matches BROWSER_CLIENT_HOST_VIEWER_CHANGED_CHANNEL in browser-client-host-placement.ts.
const BROWSER_CLIENT_HOST_VIEWER_CHANGED_CHANNEL =
  'runtimeEnvironments:browserClientHostViewerChanged'
// Matches BROWSER_CLIENT_HOST_LOST_CHANNEL in the same file.
const BROWSER_CLIENT_HOST_LOST_CHANNEL = 'runtimeEnvironments:browserClientHostLost'
import { RUNTIME_ENVIRONMENT_DIAGNOSTICS_CHANNEL } from '../../../shared/remote-runtime/host-catalog/runtime-environment-diagnostics'
import { RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL } from '../../../shared/remote-runtime/host-catalog/runtime-environment-catalog-channel'
import { RELAYED_WSL_HOST_LIST_STALE_CHANNEL } from '../../../shared/remote-runtime/relay/relayed-wsl-host-list-channel'
import {
  WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL,
  type WslOrcadAccountNotAppliedEvent
} from '../../../shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'
import {
  closeRuntimeEnvironmentSubscriptions,
  type RuntimeEnvironmentSubscriptionEvent,
  type RuntimeEnvironmentSubscriptionIpc,
  subscribeRuntimeEnvironmentFromPreload,
  cancelRuntimeEnvironmentSubscriptionFromPreload,
  type RuntimeEnvironmentSubscriptionHandle
} from '../../runtime/runtime-environment-subscriptions'
import type { PreloadApi } from '../../api-types'
import { managedOrcadApi } from './managed-orcad-api'
import { runtimePortForwardsApi } from './runtime-port-forwards-api'
import { getWslHostsApi } from '../wsl/wsl-hosts-api'

let detach: (() => void) | undefined
const direct: RuntimeEnvironmentSubscriptionIpc = {
  invoke(channel, args) {
    if (serverPreviewEnabled) {
      if (channel === 'runtimeEnvironments:unsubscribe') {
        return unsubscribeStream({ t: 'tp', c: 'terminalPreview:serverClose', p: args })
      }
      return channel === 'runtimeEnvironments:subscribe'
        ? invokeDirect('terminalPreview:serverOpen', args)
        : Promise.resolve(false)
    }
    return channel === 'runtimeEnvironments:unsubscribe'
      ? unsubscribeStream({ t: 'server', c: channel, p: args })
      : invokeDirect(channel, args)
  },
  send(channel, args) {
    const sent = serverPreviewEnabled
      ? sendStream({ t: 'tp', c: 'terminalPreview:serverFrame', p: args })
      : sendStream({ t: 'server', c: channel, p: args })
    if (!sent) {
      throw new Error('Server stream disconnected.')
    }
  },
  on(channel, listener) {
    detach = onStream(serverPreviewEnabled ? 'terminalPreview:serverEvent' : channel, (event) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the saved server endpoint sends events on this port channel.
      listener(undefined, event as RuntimeEnvironmentSubscriptionEvent)
    )
  },
  removeListener() {
    detach?.()
    detach = undefined
  }
}

const bindTeammateView = (args: { view: string; environmentId: string }): Promise<void> =>
  ipcRenderer.invoke('runtimeEnvironments:bindTeammateView', args)
const pairedView = ORCA_DESKTOP_CORE_OWNER_IS_BACKEND ? pairedTeammateView(bindTeammateView) : null

if (pairedView) {
  backendUsageTransport.onConnectionChanged((connected, state) => {
    if (!connected && !state?.initial) {
      pairedView.disconnected()
      if (documentIpcEnabled || serverPreviewEnabled) {
        closeRuntimeEnvironmentSubscriptions(direct)
      }
    }
  })
}

function invokeServer<T>(channel: string, args: { selector: string }): Promise<T> {
  const wait = pairedView?.pending(args.selector)
  return wait ? wait(() => ipcRenderer.invoke(channel, args)) : ipcRenderer.invoke(channel, args)
}

const serverSubscriptionIpc = documentIpcEnabled || serverPreviewEnabled ? direct : ipcRenderer

export const runtimeEnvironmentsApi = {
  ...(serverPreviewEnabled ? { previewOnly: true as const } : {}),
  desktopCreatedChatIds: (): Promise<string[]> =>
    ipcRenderer.invoke('runtimeEnvironments:desktopCreatedChatIds'),
  getStatusSnapshots: (): Promise<RuntimeHostStatusSnapshot[]> =>
    ipcRenderer.invoke('runtimeEnvironments:getStatusSnapshots'),
  listRelayedWslHosts: (pairedEnvironmentId?: string): Promise<RelayedWslHostMachine[]> =>
    ipcRenderer.invoke('runtimeEnvironments:listRelayedWslHosts', pairedEnvironmentId),
  onStatusChanged: (callback: (snapshot: RuntimeHostStatusSnapshot) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      snapshot: RuntimeHostStatusSnapshot
    ): void => callback(snapshot)
    return subscribeToIpc(RUNTIME_HOST_STATUS_CHANNEL, listener)
  },
  onRelayedWslHostListStale: (callback: (pairedEnvironmentId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pairedEnvironmentId: string): void =>
      callback(pairedEnvironmentId)
    return subscribeToIpc(RELAYED_WSL_HOST_LIST_STALE_CHANNEL, listener)
  },
  onCatalogChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc(RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL, listener)
  },
  list: (): Promise<PublicKnownRuntimeEnvironment[]> =>
    ipcRenderer.invoke('runtimeEnvironments:list'),
  addFromPairingCode: (args: {
    name: string
    pairingCode: string
  }): Promise<{ environment: PublicKnownRuntimeEnvironment }> =>
    ipcRenderer.invoke('runtimeEnvironments:addFromPairingCode', args),
  verifyAndAddFromPairingCode: async (
    args: {
      name: string
      pairingCode: string
      allowLoopback?: boolean
      requestId?: string
      cancelToken?: string
    },
    options?: {
      onStage?: (stage: PairingVerificationStageEvent['stage']) => void
    }
  ): Promise<VerifyAndAddRuntimeEnvironmentResult> => {
    // Why: AbortSignal loses its prototype across contextBridge; the renderer cancels by requestId.
    const requestId = args.requestId ?? createNonSecureContextUuid()
    const onStage = options?.onStage
    const stageListener = onStage
      ? (_event: Electron.IpcRendererEvent, payload: PairingVerificationStageEvent): void => {
          if (payload?.requestId === requestId) {
            onStage(payload.stage)
          }
        }
      : null
    try {
      if (stageListener) {
        ipcRenderer.on(PAIRING_VERIFICATION_STAGE_CHANNEL, stageListener)
      }
      return await ipcRenderer.invoke('runtimeEnvironments:verifyAndAddFromPairingCode', {
        ...args,
        requestId
      })
    } finally {
      if (stageListener) {
        ipcRenderer.removeListener(PAIRING_VERIFICATION_STAGE_CHANNEL, stageListener)
      }
    }
  },
  cancelVerifyAndAddFromPairingCode: (args: {
    requestId: string
    cancelToken: string
  }): Promise<PairingVerificationCancelResult> =>
    ipcRenderer.invoke(PAIRING_VERIFICATION_CANCEL_CHANNEL, {
      requestId: args.requestId,
      cancelToken: args.cancelToken
    }),
  repairFromPairingCode: (args: {
    selector: string
    pairingCode: string
  }): Promise<VerifyAndAddRuntimeEnvironmentResult> =>
    ipcRenderer.invoke('runtimeEnvironments:repairFromPairingCode', args),
  bindTeammateView: pairedView?.open ?? bindTeammateView,
  ...(pairedView
    ? { restoreTeammateViews: pairedView.restore, releaseTeammateView: pairedView.release }
    : {}),
  resolve: (args: { selector: string }): Promise<PublicKnownRuntimeEnvironment> =>
    ipcRenderer.invoke('runtimeEnvironments:resolve', args),
  remove: (args: { selector: string }): Promise<RuntimeEnvironmentRemoval> =>
    ipcRenderer.invoke('runtimeEnvironments:remove', args),
  disconnect: (args: {
    selector: string
  }): Promise<{ disconnected: PublicKnownRuntimeEnvironment }> =>
    ipcRenderer.invoke('runtimeEnvironments:disconnect', args),
  connect: (args: {
    selector: string
    timeoutMs?: number
  }): Promise<RuntimeRpcResponse<RuntimeStatus>> =>
    invokeServer('runtimeEnvironments:connect', args),
  getStatus: (args: {
    selector: string
    timeoutMs?: number
    observeOnly?: true
    force?: true
  }): Promise<RuntimeRpcResponse<RuntimeStatus>> =>
    invokeServer('runtimeEnvironments:getStatus', args),
  onSharedControlDiagnostics: (
    callback: (event: {
      environmentId: string
      transportGeneration: number
      diagnostics: RemoteRuntimeSharedConnectionDiagnostics
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        environmentId: string
        transportGeneration: number
        diagnostics: RemoteRuntimeSharedConnectionDiagnostics
      }
    ): void => callback(data)
    return subscribeToIpc(RUNTIME_ENVIRONMENT_DIAGNOSTICS_CHANNEL, listener)
  },
  onWslAccountNotApplied: (
    callback: (event: WslOrcadAccountNotAppliedEvent) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: WslOrcadAccountNotAppliedEvent
    ): void => callback(data)
    return subscribeToIpc(WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL, listener)
  },
  prepareBrowserClientHostPlacement: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:prepareBrowserClientHostPlacement', args),
  browserClientHostViewer: (environmentId) =>
    ipcRenderer.invoke('runtimeEnvironments:browserClientHostViewer', environmentId),
  onBrowserClientHostViewerChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: BrowserClientHostViewerChangedEvent
    ): void => callback(data)
    return subscribeToIpc(BROWSER_CLIENT_HOST_VIEWER_CHANGED_CHANNEL, listener)
  },
  onBrowserClientHostLost: (callback: (event: BrowserClientHostLostEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserClientHostLostEvent): void =>
      callback(data)
    return subscribeToIpc(BROWSER_CLIENT_HOST_LOST_CHANNEL, listener)
  },
  retryConnectionsNow: (): Promise<void> =>
    ipcRenderer.invoke('runtimeEnvironments:retryConnectionsNow'),
  call: (args: {
    selector: string
    method: string
    params?: unknown
    timeoutMs?: number
    responseTimeoutMs?: number
    chatImage?: boolean
    expectedEnvironmentPairingRevision?: number
    expectedEnvironmentRuntimeId?: string
    background?: boolean
    wake?: boolean
    personAsked?: boolean
    directSendQueuedAt?: number
    orchestrationRequestId?: string
  }): Promise<RuntimeRpcResponse<unknown>> => invokeServer('runtimeEnvironments:call', args),
  cancelSubscription: (args: { subscriptionId: string }): Promise<void> =>
    pairedView?.cancel(args.subscriptionId)
      ? Promise.resolve()
      : cancelRuntimeEnvironmentSubscriptionFromPreload(serverSubscriptionIpc, args.subscriptionId),
  subscribe: async (
    args: {
      subscriptionId?: string
      selector: string
      method: string
      params?: unknown
      timeoutMs?: number
      expectedEnvironmentPairingRevision?: number
      expectedEnvironmentRuntimeId?: string
      background?: boolean
      wake?: boolean
      personAsked?: boolean
    },
    callbacks: {
      onResponse: (response: RuntimeRpcResponse<unknown>) => void
      onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
      onError?: (error: { code: string; message: string }) => void
      onClose?: () => void
    }
  ): Promise<RuntimeEnvironmentSubscriptionHandle> => {
    const wait = pairedView?.pending(args.selector)
    const subscribe = () =>
      subscribeRuntimeEnvironmentFromPreload(serverSubscriptionIpc, args, callbacks)
    return wait ? wait(subscribe, args.subscriptionId) : subscribe()
  },
  managedOrcad: managedOrcadApi,
  portForwards: runtimePortForwardsApi,
  wslHosts: getWslHostsApi()
} satisfies PreloadApi['runtimeEnvironments']
