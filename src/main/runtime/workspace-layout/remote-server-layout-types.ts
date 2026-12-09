// Shared transport & ownership-port contracts for desktop main's remote layout client.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type {
  LayoutApplyReply,
  LayoutCommand,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { GroupLayoutCommand } from '../window-ownership/window-group-commit'
import type { WorkspaceTabOverviewEntry } from '../window-ownership/window-hidden-tabs-overview'

export type RemoteLayoutUpstreamCallbacks = {
  readonly onResponse: (response: RuntimeRpcResponse<unknown>) => void
  readonly onError: (error: { code: string; message: string }) => void
  readonly onClose: () => void
}

export type RemoteServerLayoutTransport = {
  readonly getInitialStatuses: () => readonly RuntimeHostStatusSnapshot[]
  readonly getStatus: (environmentId: string) => RuntimeHostStatusSnapshot | null
  readonly onStatusChanged: (listener: (snapshot: RuntimeHostStatusSnapshot) => void) => () => void
  readonly subscribeLayout: (
    environmentId: string,
    callbacks: RemoteLayoutUpstreamCallbacks,
    signal: AbortSignal
  ) => Promise<{ close: () => void }>
  readonly applyLayout: (
    environmentId: string,
    command: LayoutCommand
  ) => Promise<LayoutApplyReply | null>
}

export type SubscribeRemoteWindowOptions = {
  readonly environmentId: string
  readonly subscriptionId: string
  readonly windowKey: string
  readonly wanted?: (key: string) => boolean
  readonly emit: (frame: WorkspaceLayoutStreamFrame) => void
  readonly onRefused?: (code: string) => void
}

export type RemoteServerCatalogLookup = {
  readonly hasWorkspace: (ws: WorkspaceIdentity) => boolean
  readonly hasWorkspaceForRepo: (hostId: ExecutionHostId, repoId: string) => boolean
}

export type RemoteSplitWorkspaceLayouts = {
  readonly isPureClientHost: (hostId: ExecutionHostId) => boolean
  readonly readWorkspace: (ws: WorkspaceIdentity) => WorkspaceLayout | undefined
  readonly hasLayoutPartition: (ws: WorkspaceIdentity) => boolean
  readonly tabLabel: (ws: WorkspaceIdentity, tabId: string) => string | null
  readonly readWorkspaceTabOverview: (ws: WorkspaceIdentity) => WorkspaceTabOverviewEntry[]
  readonly applyInCommit: (
    ws: WorkspaceIdentity,
    command: GroupLayoutCommand,
    commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean
  ) => Promise<LayoutApplyReply>
}
