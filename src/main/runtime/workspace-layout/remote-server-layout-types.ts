// Shared transport & ownership-port contracts for desktop main's remote layout client.

import type { ReadMovedDrafts } from './remote-server-moved-drafts'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  WindowWorkspaceRef,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { sameJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneTree,
  WorkspaceLayoutRecordChange
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  WorkspaceLayoutSnapshotEntry,
  WorkspaceLayoutStreamFrame
} from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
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
  readonly listSavedSessionHostIds?: () => readonly ExecutionHostId[]
  /** Puts the stored sessions on disk; rejects when that failed. */
  readonly flushStoredSessions?: () => Promise<void>
  readonly onHandBackToStore?: (hostId: ExecutionHostId, session: WorkspaceSessionState) => void
  readonly onFreezeChanged?: (environmentId: string, frozen: boolean) => void
  readonly readMovedDrafts?: ReadMovedDrafts
  /** The main window still shows its page from before a move's commit. */
  readonly isMoveReloadPending?: () => boolean
  /** Windows save this server's unsaved texts to its saved session again, as an older Orca runs there. */
  readonly savesToSession?: (environmentId: string) => boolean
}

export type OverlayHooks = Omit<PureClientPartitionsHooks, 'onHandBackToStore' | 'onFreezeChanged'>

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

export type RemoteServerStreamStatus = 'connecting' | 'live' | 'reconnecting' | 'refused' | 'closed'

export type RemoteCacheApplyResult =
  | {
      readonly kind: 'reset'
      readonly epoch?: string
      readonly seq?: number
      readonly workspaces: WorkspaceLayoutSnapshotEntry[]
    }
  | {
      readonly kind: 'records'
      readonly epoch: string
      readonly seq: number
      readonly workspaces: WorkspaceLayoutRecordChange[]
    }
  | {
      readonly kind: 'workspace'
      readonly key: string
      readonly layout: PublishedWorkspaceLayout
      readonly seq?: number
    }
  | { readonly kind: 'removed'; readonly key: string; readonly seq?: number }
  | { readonly kind: 'resync'; readonly reason: string }

export type DesktopTranslatedLayout = {
  readonly published: PublishedWorkspaceLayout
  readonly layout: WorkspaceLayout
}

export type RemoteLayoutStructuralDelta =
  | { readonly kind: 'replace'; readonly notifyCommit?: boolean }
  | {
      readonly kind: 'delta'
      readonly updatedKeys: readonly string[]
      readonly removedKeys: readonly string[]
      readonly notifyCommit?: boolean
    }

const savedTerminalHandleOf = (pane: {
  readonly terminalHandle?: string
  readonly status?: string
}): string | undefined =>
  pane.status === undefined && pane.terminalHandle ? pane.terminalHandle : undefined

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

/** Capture previous saved terminal handles for workspaces with incoming bindings updates before cache mutation. */
export function capturePrevPaneHandles(
  cache: ReadableRemoteLayoutCache,
  changes: readonly WorkspaceLayoutRecordChange[]
): Map<string, Map<string, string>> | undefined {
  let byWorkspace: Map<string, Map<string, string>> | undefined
  for (const change of changes) {
    if (
      change.change !== 'records' ||
      ((change.bindings?.set?.length ?? 0) === 0 && (change.bindings?.removed?.length ?? 0) === 0)
    ) {
      continue
    }
    const prev = cache.get(change.key)
    if (!prev) {
      continue
    }
    const byLeaf = new Map<string, string>()
    for (const tab of prev.tabs) {
      for (const pane of tab.terminal?.panes ?? []) {
        const handle = savedTerminalHandleOf(pane)
        if (handle) {
          byLeaf.set(pane.leafId, handle)
        }
      }
    }
    ;(byWorkspace ??= new Map()).set(change.key, byLeaf)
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

function hasSavedTerminalHandleChange(
  bindings: NonNullable<Extract<WorkspaceLayoutRecordChange, { change: 'records' }>['bindings']>,
  prevHandles: Map<string, string> | undefined
): boolean {
  if (!prevHandles) {
    return (bindings.set?.length ?? 0) > 0 || (bindings.removed?.length ?? 0) > 0
  }
  for (const binding of bindings.set ?? []) {
    if (prevHandles.get(binding.leafId) !== savedTerminalHandleOf(binding)) {
      return true
    }
  }
  return (bindings.removed ?? []).some((leafId) => prevHandles.has(leafId))
}

/** Extract which workspaces structurally changed (or updated a saved terminalHandle) in an applied frame. */
export function extractRemoteStructuralDelta(
  applied:
    | { readonly kind: 'reset' }
    | { readonly kind: 'workspace'; readonly key: string }
    | { readonly kind: 'removed'; readonly key: string }
    | { readonly kind: 'records'; readonly workspaces: readonly WorkspaceLayoutRecordChange[] },
  prevPaneRoots?: Map<string, Map<string, unknown>>,
  prevPaneHandles?: Map<string, Map<string, string>>
): RemoteLayoutStructuralDelta | null {
  if (applied.kind === 'reset') {
    return { kind: 'replace', notifyCommit: true }
  }
  if (applied.kind === 'workspace') {
    return { kind: 'delta', updatedKeys: [applied.key], removedKeys: [], notifyCommit: true }
  }
  if (applied.kind === 'removed') {
    return { kind: 'delta', updatedKeys: [], removedKeys: [applied.key], notifyCommit: true }
  }
  const updatedKeys: string[] = []
  const removedKeys: string[] = []
  let hasStructural = false
  for (const change of applied.workspaces) {
    if (change.change === 'removed') {
      removedKeys.push(change.key)
      hasStructural = true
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
      hasStructural = true
    } else if (
      change.bindings &&
      hasSavedTerminalHandleChange(change.bindings, prevPaneHandles?.get(change.key))
    ) {
      updatedKeys.push(change.key)
    }
  }
  return updatedKeys.length > 0 || removedKeys.length > 0
    ? { kind: 'delta', updatedKeys, removedKeys, notifyCommit: hasStructural }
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

export const listCachedWorkspaces = (
  sessions: ReadonlyMap<string, { readonly cache: ReadableRemoteLayoutCache }>,
  servers: ReadonlyMap<string, unknown>
): WindowWorkspaceRef[] =>
  [...sessions].flatMap(([environmentId, { cache }]) =>
    servers.has(environmentId)
      ? cache.snapshot().map(({ key }) => ({
          hostId: toRuntimeExecutionHostId(environmentId),
          workspaceKey: key
        }))
      : []
  )

export type RemoteServerCatalogLookup = {
  readonly hasWorkspace: (ws: WorkspaceIdentity) => boolean
  readonly hasWorkspaceForRepo: (hostId: ExecutionHostId, repoId: string) => boolean
  readonly listWorkspaces: () => readonly WindowWorkspaceRef[]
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
