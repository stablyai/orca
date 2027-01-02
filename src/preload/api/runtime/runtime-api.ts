import type { RelayedWslHostMachine } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type {
  RendererStatusPublication,
  RendererStatusAck
} from '../../../shared/agent-status/renderer-status-publication'
import type { ManagedOrcadPreloadApi } from './managed-orcad-api'
import type { RuntimePortForwardsPreloadApi } from './runtime-port-forwards-api'
import type { WslHostsPreloadApi } from '../wsl/wsl-hosts-api'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraphResult,
  RuntimeStatus,
  RuntimeTerminalDriverState
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { ClientHostedBrowserRowsEvent } from '../../../shared/browser/client-hosting/client-hosted-browser-rows'
import type { SidebarInputsChangedEvent } from '../../../shared/sidebar-list/feed/sidebar-inputs-feed-contract'
import type {
  PublicKnownRuntimeEnvironment,
  RuntimeEnvironmentRemoval
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  PairingVerificationCancelResult,
  PairingVerificationStage,
  VerifyAndAddRuntimeEnvironmentResult
} from '../../../shared/remote-runtime/pairing/remote-pairing-verification'
import type {
  BrowserClientHostPlacementPreparationRequest,
  BrowserPageCreationPlacement,
  BrowserClientHostLostEvent,
  BrowserClientHostViewer,
  BrowserClientHostViewerChangedEvent
} from '../../../shared/browser/client-hosting/browser-client-host-placement'
import type { RemoteRuntimeSharedConnectionDiagnostics } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { WslOrcadAccountNotAppliedEvent } from '../../../shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'

type RuntimeEnvironmentSubscriptionHandle = {
  unsubscribe: () => void
  sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => void
  trySendBinary?: (bytes: Uint8Array<ArrayBufferLike>) => Promise<boolean>
}

export type RuntimeApi = {
  runtime: {
    syncAgentStatus: (batch: RendererStatusPublication) => Promise<RendererStatusAck>
    syncWindowGraph: (
      graph: RuntimeRendererSyncWindowGraph
    ) => Promise<RuntimeSyncWindowGraphResult>
    getStatus: () => Promise<RuntimeStatus>
    call: (args: {
      method: string
      params?: unknown
      /** An orchestration mutation's contract and idempotency key, as the CLI sends them. */
      orchestration?: { contractVersion: number; requestId: string }
    }) => Promise<RuntimeRpcResponse<unknown>>
    subscribe: (
      args: { method: string; params?: unknown },
      callback: (response: RuntimeRpcResponse<unknown>) => void,
      onLost?: () => void
    ) => Promise<RuntimeEnvironmentSubscriptionHandle>
    getTerminalFitOverrides: () => Promise<
      { ptyId: string; mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }[]
    >
    getTerminalDrivers: () => Promise<
      {
        ptyId: string
        driver: RuntimeTerminalDriverState
      }[]
    >
    getBrowserDrivers: () => Promise<
      {
        browserPageId: string
        driver: RuntimeTerminalDriverState
      }[]
    >
    getBrowserRemoteViewerPages?: () => Promise<string[]>
    getClientHostedBrowserRows: () => Promise<ClientHostedBrowserRowsEvent[]>
    restoreTerminalFit: (ptyId: string) => Promise<{ restored: boolean }>
    reclaimBrowserForDesktop: (browserPageId: string) => Promise<{ reclaimed: boolean }>
    onTerminalFitOverrideChanged: (
      callback: (event: {
        ptyId: string
        mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit'
        cols: number
        rows: number
      }) => void
    ) => () => void
    onTerminalDriverChanged: (
      callback: (event: { ptyId: string; driver: RuntimeTerminalDriverState }) => void
    ) => () => void
    onNativeChatLaunchDraftResolved?: (
      callback: (event: { tabId: string; text: string; createdAt: number }) => void
    ) => () => void
    onBrowserDriverChanged: (
      callback: (event: { browserPageId: string; driver: RuntimeTerminalDriverState }) => void
    ) => () => void
    // Older preloads lack this signal.
    onBrowserRemoteViewersChanged?: (
      callback: (event: { browserPageId: string; hasRemoteViewers: boolean }) => void
    ) => () => void
    onClientHostedBrowserRowsChanged: (
      callback: (event: ClientHostedBrowserRowsEvent) => void
    ) => () => void
    onSidebarInputsChanged: (callback: (event: SidebarInputsChangedEvent) => void) => () => void
    onOrchestrationSessionWorkersChanged?: (
      callback: (event: { sessionId: string }) => void
    ) => () => void
    onPeerMailReturned?: (callback: () => void) => () => void
    onMcpServersChanged?: (callback: () => void) => () => void
    onThreadsChanged?: (callback: () => void) => () => void
  }
  runtimeEnvironments: {
    readonly previewOnly?: true
    desktopCreatedChatIds?: () => Promise<string[]>
    getStatusSnapshots: () => Promise<RuntimeHostStatusSnapshot[]>
    onStatusChanged: (callback: (snapshot: RuntimeHostStatusSnapshot) => void) => () => void
    // Absent in the web client, whose catalog lives in the browser rather than a CLI-editable file.
    onCatalogChanged?: (callback: () => void) => () => void
    list: () => Promise<PublicKnownRuntimeEnvironment[]>
    /** Paired machines' own WSL hosts this client reaches through them; absent where none are. */
    listRelayedWslHosts?: (pairedEnvironmentId?: string) => Promise<RelayedWslHostMachine[]>
    /** A paired machine's relayed-host socket is ready again: read its WSL host list on it. */
    onRelayedWslHostListStale?: (callback: (pairedEnvironmentId: string) => void) => () => void
    addFromPairingCode: (args: {
      name: string
      pairingCode: string
    }) => Promise<{ environment: PublicKnownRuntimeEnvironment }>
    verifyAndAddFromPairingCode: (
      args: {
        name: string
        pairingCode: string
        allowLoopback?: boolean
        requestId?: string
        /** Per-attempt token: a cancel for a reused requestId must not reach a successor attempt. */
        cancelToken?: string
      },
      options?: {
        onStage?: (stage: PairingVerificationStage) => void
      }
    ) => Promise<VerifyAndAddRuntimeEnvironmentResult>
    /** Aborts one in-flight attempt by its requestId and token; AbortSignal cannot cross contextBridge. */
    cancelVerifyAndAddFromPairingCode: (args: {
      requestId: string
      cancelToken: string
    }) => Promise<PairingVerificationCancelResult>
    /** Replaces a revoked pairing in place; refuses a link for a different server. */
    repairFromPairingCode: (args: {
      selector: string
      pairingCode: string
    }) => Promise<VerifyAndAddRuntimeEnvironmentResult>
    /** Names the paired server hosting the agent of a teammate view this window opens. */
    bindTeammateView: (args: { view: string; environmentId: string }) => Promise<void>
    restoreTeammateViews?: () => void
    releaseTeammateView?: (view: string) => void
    resolve: (args: { selector: string }) => Promise<PublicKnownRuntimeEnvironment>
    remove: (args: { selector: string }) => Promise<RuntimeEnvironmentRemoval>
    disconnect: (args: {
      selector: string
    }) => Promise<{ disconnected: PublicKnownRuntimeEnvironment }>
    connect: (args: {
      selector: string
      timeoutMs?: number
    }) => Promise<RuntimeRpcResponse<RuntimeStatus>>
    getStatus: (args: {
      selector: string
      timeoutMs?: number
      observeOnly?: true
      /** A user-requested check that probes now even while a recent failure is backing off. */
      force?: true
    }) => Promise<RuntimeRpcResponse<RuntimeStatus>>
    onSharedControlDiagnostics?: (
      callback: (event: {
        environmentId: string
        transportGeneration: number
        diagnostics: RemoteRuntimeSharedConnectionDiagnostics
      }) => void
    ) => () => void
    // Absent in the web client, which has no desktop account shim.
    onWslAccountNotApplied?: (
      callback: (event: WslOrcadAccountNotAppliedEvent) => void
    ) => () => void
    prepareBrowserClientHostPlacement: (
      args: BrowserClientHostPlacementPreparationRequest
    ) => Promise<BrowserPageCreationPlacement>
    // Absent in the web client, which hosts no browser pages.
    browserClientHostViewer?: (environmentId: string) => Promise<BrowserClientHostViewer | null>
    onBrowserClientHostViewerChanged?: (
      callback: (event: BrowserClientHostViewerChangedEvent) => void
    ) => () => void
    onBrowserClientHostLost?: (callback: (event: BrowserClientHostLostEvent) => void) => () => void
    // Resume/online events advance only pending shared-control reconnect timers.
    retryConnectionsNow?: () => Promise<void>
    call: (args: {
      selector: string
      method: string
      params?: unknown
      timeoutMs?: number
      /** Reply budget once the host is reachable; timeoutMs still bounds connect and handshake. */
      responseTimeoutMs?: number
      /** A chat picture: it waits in places of its own. */
      chatImage?: boolean
      expectedEnvironmentPairingRevision?: number
      expectedEnvironmentRuntimeId?: string
      /** A poll: no use of an idle WSL host, and never wakes one Orca stopped idle. */
      background?: boolean
      /** The user asked for it: it may wake a WSL host Orca stopped idle. */
      wake?: boolean
      /** An explicit act, not an inferred gesture: it may reconnect a host whose server is down. */
      personAsked?: boolean
      directSendQueuedAt?: number
      /** An orchestration write's retry key: the host keeps its receipt and replays it. */
      orchestrationRequestId?: string
    }) => Promise<RuntimeRpcResponse<unknown>>
    cancelSubscription: (args: { subscriptionId: string }) => Promise<void>
    subscribe: (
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
    ) => Promise<RuntimeEnvironmentSubscriptionHandle>
    // Only desktop clients deploy servers over SSH.
    managedOrcad?: ManagedOrcadPreloadApi
    // Only desktop clients listen on their own loopback for a server's ports.
    portForwards?: RuntimePortForwardsPreloadApi
    // Only Windows desktops (or e2e fakes) host WSL distros.
    wslHosts?: WslHostsPreloadApi
  }
  wsl: {
    /** wsl.exe refused this distro; true when the registry confirms it gone and main forgot it. */
    confirmUnregisteredDistro: (distro: string) => Promise<boolean>
    /** The `\\wsl.localhost\<distro>` spelling of a path on a drive mapped to a distro share; else null. */
    resolveMappedDrivePath: (path: string) => Promise<string | null>
    /** Only Linux paths verified against the distro's current Windows drive mounts. */
    resolveDriveMountPaths: (distro: string, paths: string[]) => Promise<Record<string, string>>
  }
}
