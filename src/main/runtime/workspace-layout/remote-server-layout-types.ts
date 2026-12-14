// Shared transport & ownership-port contracts for desktop main's remote layout client.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { sameJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneTree,
  WorkspaceLayoutRecordChange
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type {
  LayoutApplyReply,
  LayoutCommand,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { GroupLayoutCommand } from '../window-ownership/window-group-commit'
import type { WorkspaceTabOverviewEntry } from '../window-ownership/window-hidden-tabs-overview'

export type PureClientPartitionsHooks = {
  readonly getLiveWindowKeys?: () => readonly string[]
  readonly readStoredSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null
  readonly onHandBackToStore?: (hostId: ExecutionHostId, session: WorkspaceSessionState) => void
  readonly onFreezeChanged?: (environmentId: string, frozen: boolean) => void
}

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
    command: LayoutCommand,
    options?: { readonly durable?: boolean }
  ) => Promise<LayoutApplyReply | null>
}

export type SubscribeRemoteWindowOptions = {
  readonly environmentId: string
  readonly subscriptionId: string
  readonly windowKey: string
  readonly wanted?: (key: string) => boolean
  readonly emit: (frame: WorkspaceLayoutStreamFrame) => void
  readonly onRefused?: (code: string) => void
  readonly refresh?: boolean
}

export type RemoteLayoutStructuralDelta =
  | { readonly kind: 'replace' }
  | {
      readonly kind: 'delta'
      readonly updatedKeys: readonly string[]
      readonly removedKeys: readonly string[]
    }

/** Capture previous pane tree roots for workspaces with incoming paneTrees updates before cache mutation. */
export function capturePrevPaneRoots(
  cache: ReadableRemoteLayoutCache,
  changes: readonly WorkspaceLayoutRecordChange[]
): Map<string, Map<string, unknown>> | undefined {
  let byWorkspace: Map<string, Map<string, unknown>> | undefined
  for (const change of changes) {
    if (change.change !== 'records' || !(change.paneTrees?.set?.length ?? 0)) {
      continue
    }
    const prev = cache.get(change.key)
    if (!prev) {
      continue
    }
    const byTab = new Map<string, unknown>()
    for (const tab of prev.tabs) {
      if (tab.terminal) {
        byTab.set(tab.id, tab.terminal.root)
      }
    }
    ;(byWorkspace ??= new Map()).set(change.key, byTab)
  }
  return byWorkspace
}

function hasStructuralPaneTreeChange(
  paneTrees: readonly PublishedPaneTree[],
  prevRoots: Map<string, unknown> | undefined
): boolean {
  for (const tree of paneTrees) {
    if (!prevRoots || !sameJson(prevRoots.get(tree.tabId), tree.root)) {
      return true
    }
  }
  return false
}

/** Extract which workspaces structurally changed in an applied remote layout frame (S4). */
export function extractRemoteStructuralDelta(
  applied:
    | { readonly kind: 'reset' }
    | { readonly kind: 'workspace'; readonly key: string }
    | { readonly kind: 'removed'; readonly key: string }
    | { readonly kind: 'records'; readonly workspaces: readonly WorkspaceLayoutRecordChange[] },
  prevPaneRoots?: Map<string, Map<string, unknown>>
): RemoteLayoutStructuralDelta | null {
  if (applied.kind === 'reset') {
    return { kind: 'replace' }
  }
  if (applied.kind === 'workspace') {
    return { kind: 'delta', updatedKeys: [applied.key], removedKeys: [] }
  }
  if (applied.kind === 'removed') {
    return { kind: 'delta', updatedKeys: [], removedKeys: [applied.key] }
  }
  const updatedKeys: string[] = []
  const removedKeys: string[] = []
  for (const change of applied.workspaces) {
    if (change.change === 'removed') {
      removedKeys.push(change.key)
    } else if (
      change.change === 'layout' ||
      change.workspace !== undefined ||
      (change.tabs?.set?.length ?? 0) > 0 ||
      (change.tabs?.removed?.length ?? 0) > 0 ||
      (change.paneTrees?.removed?.length ?? 0) > 0 ||
      ((change.paneTrees?.set?.length ?? 0) > 0 &&
        hasStructuralPaneTreeChange(change.paneTrees!.set!, prevPaneRoots?.get(change.key))) ||
      (change.editorFiles?.set?.length ?? 0) > 0 ||
      (change.editorFiles?.removed?.length ?? 0) > 0 ||
      (change.browserTabs?.set?.length ?? 0) > 0 ||
      (change.browserTabs?.removed?.length ?? 0) > 0
    ) {
      updatedKeys.push(change.key)
    }
  }
  return updatedKeys.length > 0 || removedKeys.length > 0
    ? { kind: 'delta', updatedKeys, removedKeys }
    : null
}

export type ReadableRemoteLayoutCache = {
  readonly hadLiveSnapshot: boolean
  get(key: string): PublishedWorkspaceLayout | undefined
  snapshot(): { key: string; layout: PublishedWorkspaceLayout }[]
}

export function snapshotMapFromRemoteCache(
  cache: ReadableRemoteLayoutCache | undefined
): Record<string, PublishedWorkspaceLayout> | null {
  return cache?.hadLiveSnapshot
    ? Object.fromEntries(cache.snapshot().map((entry) => [entry.key, entry.layout]))
    : null
}

export function updatedEntriesFromRemoteCache(
  cache: ReadableRemoteLayoutCache,
  keys: readonly string[]
): { key: string; layout: PublishedWorkspaceLayout }[] {
  const updated: { key: string; layout: PublishedWorkspaceLayout }[] = []
  for (const key of keys) {
    const layout = cache.get(key)
    if (layout) {
      updated.push({ key, layout })
    }
  }
  return updated
}

export type RemoteServerCatalogLookup = {
  readonly hasWorkspace: (ws: WorkspaceIdentity) => boolean
  readonly hasWorkspaceForRepo: (hostId: ExecutionHostId, repoId: string) => boolean
}

export type RemoteSplitWorkspaceLayouts = {
  readonly isPureClientHost: (hostId: ExecutionHostId) => boolean
  readonly isOutdatedHost: (hostId: ExecutionHostId) => boolean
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
