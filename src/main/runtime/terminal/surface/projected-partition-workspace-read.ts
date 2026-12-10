// Non-materialized delta tracking and single-workspace reads over ProjectedPartition.

import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  pickStoredFields,
  setSafeProp
} from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import { VIEW_SESSION_FIELDS } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { MAX_PARTIAL_RELOAD_DELTA_CHAIN } from './workspace-layout-partition-merge'
import type { PartitionLoad } from './workspace-layout-partition-reload'
import type { PartitionOverlay } from './workspace-layout-runtime-overlay'
import { omitRecordKeys } from './workspace-layout-transient-tab-overlay'
import type { ProjectedPartition } from './projected-layout-partition'
import type { TouchedPartition } from './terminal-surface-incremental-runtime'

type ProjectedPartitionDeltaLog = {
  nextRevision: number
  entries: { revision: number; keys: readonly string[]; moved: boolean }[]
}

const projectedPartitionRevisions = new WeakMap<
  ProjectedPartition,
  { log: ProjectedPartitionDeltaLog; revision: number }
>()

export function recordProjectedPartitionDelta(
  partition: ProjectedPartition,
  delta: { previous: ProjectedPartition; keys: readonly string[]; moved: boolean }
): void {
  const prevInfo = projectedPartitionRevisions.get(delta.previous)
  if (prevInfo && prevInfo.revision === prevInfo.log.nextRevision) {
    const revision = ++prevInfo.log.nextRevision
    prevInfo.log.entries.push({ revision, keys: delta.keys, moved: delta.moved })
    if (prevInfo.log.entries.length > MAX_PARTIAL_RELOAD_DELTA_CHAIN) {
      prevInfo.log.entries.shift()
    }
    projectedPartitionRevisions.set(partition, { log: prevInfo.log, revision })
    return
  }
  const log: ProjectedPartitionDeltaLog = {
    nextRevision: 1,
    entries: [{ revision: 1, keys: delta.keys, moved: delta.moved }]
  }
  projectedPartitionRevisions.set(delta.previous, { log, revision: 0 })
  projectedPartitionRevisions.set(partition, { log, revision: 1 })
}

export function projectedPartitionDeltaBetween(
  previous: ProjectedPartition,
  current: ProjectedPartition,
  options?: { allowMoved?: boolean }
): Set<string> | null {
  if (previous === current) {
    return new Set()
  }
  const prevInfo = projectedPartitionRevisions.get(previous)
  const currInfo = projectedPartitionRevisions.get(current)
  if (
    !prevInfo ||
    !currInfo ||
    prevInfo.log !== currInfo.log ||
    currInfo.revision <= prevInfo.revision
  ) {
    return null
  }
  const { entries } = currInfo.log
  if (
    entries.length === 0 ||
    currInfo.revision - prevInfo.revision > MAX_PARTIAL_RELOAD_DELTA_CHAIN ||
    entries[0]!.revision > prevInfo.revision + 1
  ) {
    return null
  }
  const allowMoved = options?.allowMoved === true
  const keys = new Set<string>()
  for (const entry of entries) {
    if (entry.revision <= prevInfo.revision) {
      continue
    }
    if (entry.revision > currInfo.revision) {
      break
    }
    if (entry.moved && !allowMoved) {
      return null
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return keys
}

export function collectTouchedPartitionViews(
  hostIds: readonly WorkspaceSessionPartitionId[],
  projectedHostIds: readonly WorkspaceSessionPartitionId[],
  views: readonly (ProjectedPartition | null)[],
  projectedViews: readonly (ProjectedPartition | null)[]
): TouchedPartition[] | null {
  if (
    hostIds.length !== projectedHostIds.length ||
    !hostIds.every((id, i) => id === projectedHostIds[i])
  ) {
    return null
  }
  const touched: TouchedPartition[] = []
  for (let i = 0; i < hostIds.length; i++) {
    const next = views[i]
    const prev = projectedViews[i]
    if (next === prev) {
      continue
    }
    const hostId = hostIds[i]!
    if (!prev || !next) {
      return null
    }
    const isRuntime = parseExecutionHostId(hostId)?.kind === 'runtime'
    const keys = projectedPartitionDeltaBetween(prev, next, { allowMoved: isRuntime })
    if (!keys) {
      return null
    }
    touched.push({
      partitionIndex: i,
      hostId,
      isRuntime,
      keys,
      readWorkspace: (key) => next.workspaceReadOf(key),
      readPrevWorkspace: (key) => prev.workspaceReadOf(key).workspace
    })
  }
  return touched
}

export type WorkspacePartitionRead = {
  workspace: WorkspaceLayout | undefined
  read: LoadedWorkspaceLayoutRead | null
}

function singletonRecord<T>(key: string, value: T | undefined): Record<string, T> {
  if (value === undefined) {
    return {}
  }
  const record: Record<string, T> = {}
  setSafeProp(record, key, value)
  return record
}

export function hasProjectedPartitionWorkspace(args: {
  materialized: LoadedWorkspaceLayoutRead | null
  overlay: PartitionOverlay | null
  baseLoad: PartitionLoad | null
  key: string
}): boolean {
  const { materialized, overlay, baseLoad, key } = args
  if (materialized) {
    return Object.hasOwn(materialized.layout.workspaces, key)
  }
  if (overlay?.fallbackLoaded) {
    return Object.hasOwn(overlay.fallbackLoaded.layout.workspaces, key)
  }
  if (overlay?.loneEmptyGroupKeys.includes(key)) {
    return true
  }
  if (!baseLoad) {
    return false
  }
  const pending = baseLoad.pending
  if (pending) {
    return pending.byKey.has(key)
      ? pending.byKey.get(key) !== null
      : Object.hasOwn(pending.baseLoaded.layout.workspaces, key)
  }
  return Object.hasOwn(baseLoad.loaded.layout.workspaces, key)
}

export function readProjectedPartitionWorkspace(args: {
  session: WorkspaceSessionState | null
  baseLoad: PartitionLoad | null
  overlay: PartitionOverlay | null
  materialized: LoadedWorkspaceLayoutRead | null
  materialize: () => LoadedWorkspaceLayoutRead | null
  key: string
}): WorkspacePartitionRead {
  const { session, baseLoad, overlay, materialized, materialize, key } = args
  if (!session || !baseLoad) {
    return { workspace: undefined, read: null }
  }
  if (materialized) {
    const workspace = materialized.layout.workspaces[key]
    return { workspace, read: workspace ? materialized : null }
  }
  if (overlay?.fallbackLoaded) {
    const workspace = overlay.fallbackLoaded.layout.workspaces[key]
    return { workspace, read: workspace ? overlay.fallbackLoaded : null }
  }
  if ((baseLoad.refs?.subsumedByKey.size ?? 0) > 0) {
    const loaded = materialize()
    const workspace = loaded?.layout.workspaces[key]
    return { workspace, read: workspace && loaded ? loaded : null }
  }
  const pending = baseLoad.pending
  const inPending = pending ? pending.byKey.has(key) : false
  const pendingSlice = inPending ? pending!.byKey.get(key) : undefined
  const baseLoaded = pending ? pending.baseLoaded : baseLoad.loaded
  const baseWs = inPending ? pendingSlice?.workspace : baseLoaded.layout.workspaces[key]
  const outcome = overlay
    ? overlay.overlayOutcome(key, baseWs)
    : baseWs
      ? { workspace: baseWs }
      : undefined
  const workspace = outcome?.workspace
  if (!workspace) {
    return { workspace: undefined, read: null }
  }
  const groupsEntry = inPending ? pendingSlice?.groups : baseLoaded.desktopView.groups[key]
  const baseFocused = inPending
    ? pendingSlice?.lastFocusedAt
    : baseLoaded.desktopView.lastFocusedAt[key]
  const editorDraftsEntry = inPending
    ? pendingSlice?.editorDrafts
    : baseLoaded.desktopView.editorDrafts[key]
  const baseLabels = inPending ? pendingSlice?.tabLabels : baseLoaded.facts.tabLabels[key]
  const browserTabsEntry = inPending ? pendingSlice?.browserTabs : baseLoaded.facts.browserTabs[key]
  const nextFocused = outcome?.sliceLoaded
    ? outcome.sliceLoaded.desktopView.lastFocusedAt[key]
    : outcome?.prunedTabIds?.size
      ? omitRecordKeys(baseFocused, outcome.prunedTabIds)
      : baseFocused
  const nextLabels = outcome?.sliceLoaded
    ? outcome.sliceLoaded.facts.tabLabels[key]
    : outcome?.prunedTabIds?.size
      ? omitRecordKeys(baseLabels, outcome.prunedTabIds)
      : baseLabels
  const panes: LoadedWorkspaceLayoutRead['desktopView']['panes'] = {}
  const terminalRows: LoadedWorkspaceLayoutRead['facts']['terminalRows'] = {}
  for (const tab of workspace.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    if (!inPending && pending?.removedRows.has(tab.entityId)) {
      const loaded = materialize()
      const fullWs = loaded?.layout.workspaces[key]
      return { workspace: fullWs, read: fullWs && loaded ? loaded : null }
    }
    const paneView = inPending
      ? pendingSlice?.panes.get(tab.entityId)
      : baseLoaded.desktopView.panes[tab.entityId]
    if (paneView !== undefined) {
      setSafeProp(panes, tab.entityId, paneView)
    }
    const rowFacts = inPending
      ? pendingSlice?.terminalRows.get(tab.entityId)
      : baseLoaded.facts.terminalRows[tab.entityId]
    if (rowFacts !== undefined) {
      setSafeProp(terminalRows, tab.entityId, rowFacts)
    }
  }
  const read: LoadedWorkspaceLayoutRead = {
    layout: { hostId: baseLoaded.layout.hostId, workspaces: singletonRecord(key, workspace) },
    desktopView: {
      ...pickStoredFields(session, VIEW_SESSION_FIELDS),
      activeRepoId: session.activeRepoId,
      activeWorktreeId: session.activeWorktreeId,
      activeTabId: session.activeTabId,
      groups: singletonRecord(key, groupsEntry),
      lastFocusedAt: singletonRecord(key, nextFocused),
      panes,
      editorDrafts: singletonRecord(key, editorDraftsEntry)
    },
    facts: {
      tabLabels: singletonRecord(key, nextLabels),
      terminalRows,
      scrollback: {},
      browserTabs: singletonRecord(key, browserTabsEntry)
    }
  }
  return { workspace, read }
}
