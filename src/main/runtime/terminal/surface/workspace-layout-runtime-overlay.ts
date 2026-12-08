// Thin runtime overlay over the shared name-based saved partition cache: applies in-memory pty binding generations, held editor views / empty split groups, and transient-tab pruning only on the projection and stream path.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { leafShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  tabsInOrder,
  type LayoutLeaf,
  type WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimeLayoutLoadContext } from './projected-layout-partition'
import {
  applyEditorViewsAndEmptyGroups,
  buildLoneEmptyGroupWorkspace,
  patchBesideOverlay
} from './workspace-layout-held-view-overlay'
import { recordPartialReloadDelta } from './workspace-layout-partition-merge'
import {
  hasTransientContentTab,
  workspaceFromPartitionLoad,
  type PartitionLoad
} from './workspace-layout-partition-reload'
import {
  pruneTransientTabsInWorkspace,
  type OverlayWorkspaceOutcome
} from './workspace-layout-transient-tab-overlay'

export type RuntimeOverlayStore = Pick<
  RuntimeStore,
  | 'getPtyBindingGeneration'
  | 'getPtyBindingGenerations'
  | 'getPtyBindingGenerationVersion'
  | 'getHeldLayouts'
>

const EMPTY_SET: ReadonlySet<string> = new Set()
const EMPTY_KEYS: readonly string[] = []
const hasEntries = (record: Readonly<Record<string, unknown>> | undefined): boolean =>
  record !== undefined && Object.keys(record).length > 0

function applyPtyGenerations(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  workspace: WorkspaceLayout,
  store: RuntimeOverlayStore
): WorkspaceLayout {
  const generationOf = store.getPtyBindingGeneration
  if (!generationOf) {
    return workspace
  }
  let nextLeaves: Record<string, LayoutLeaf> | null = null
  for (const tab of tabsInOrder(workspace)) {
    if (tab.kind !== 'terminal') {
      continue
    }
    const storedLayout = session.terminalLayoutsByTabId?.[tab.entityId]
    let storedLeafIds: Set<string> | null = null
    for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
      const generation = generationOf.call(store, hostId, leafId)
      if (generation === undefined) {
        continue
      }
      if (storedLayout) {
        storedLeafIds ??= new Set(collectLayoutLeafIdsInOrder(storedLayout.root))
        // Reminted duplicate leaves (leafId !== storedId) do not inherit a binding generation.
        if (!storedLeafIds.has(leafId)) {
          continue
        }
      }
      nextLeaves ??= { ...workspace.leaves }
      const existing = nextLeaves[leafId]
      Object.defineProperty(nextLeaves, leafId, {
        value: existing
          ? { ...existing, ptyGeneration: generation }
          : { ptyGeneration: generation },
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return nextLeaves ? { ...workspace, leaves: nextLeaves } : workspace
}

const hasWorkspaceInLoad = (load: PartitionLoad, key: string): boolean =>
  load.refs ? load.refs.rank.has(key) : Object.hasOwn(load.loaded.layout.workspaces, key)

function collectGenerationOverlayKeys(
  hostId: WorkspaceSessionPartitionId,
  baseLoad: PartitionLoad,
  store: RuntimeOverlayStore,
  hostGenerations: ReadonlyMap<string, number> | undefined,
  overlaidKeys: Set<string>
): void {
  if (hostGenerations !== undefined && baseLoad.refs) {
    for (const leafId of hostGenerations.keys()) {
      for (const wsKey of baseLoad.refs.byKey.keysFor(leafShareRef(leafId))) {
        overlaidKeys.add(wsKey)
      }
    }
    return
  }
  recordLayoutFallback('runtime_overlay.unindexed_scan')
  const generationOf = store.getPtyBindingGeneration!
  for (const [wsKey, ws] of Object.entries(baseLoad.loaded.layout.workspaces)) {
    for (const tab of ws.tabs) {
      if (
        tab.kind === 'terminal' &&
        collectLayoutLeafIdsInOrder(tab.panes.root).some(
          (leafId) => generationOf.call(store, hostId, leafId) !== undefined
        )
      ) {
        overlaidKeys.add(wsKey)
        break
      }
    }
  }
}

export type PartitionOverlay = {
  readonly isEmpty: boolean
  readonly fallbackLoaded: LoadedWorkspaceLayoutRead | null
  readonly overlaidKeys: ReadonlySet<string>
  readonly loneEmptyGroupKeys: readonly string[]
  overlayWorkspace(key: string, baseWorkspace?: WorkspaceLayout): WorkspaceLayout | undefined
  materializeLoaded(previous?: {
    loaded: LoadedWorkspaceLayoutRead
    changedKeys: readonly string[] | null
  }): LoadedWorkspaceLayoutRead
}

function emptyOverlay(baseLoad: PartitionLoad): PartitionOverlay {
  return {
    isEmpty: true,
    fallbackLoaded: null,
    overlaidKeys: EMPTY_SET,
    loneEmptyGroupKeys: EMPTY_KEYS,
    overlayWorkspace: (key, baseWorkspace) =>
      baseWorkspace ?? workspaceFromPartitionLoad(baseLoad, key),
    materializeLoaded: () => baseLoad.loaded
  }
}

/** Build a thin runtime overlay descriptor over one cached name-based `PartitionLoad`. */
export function createPartitionOverlay(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  baseLoad: PartitionLoad,
  store: RuntimeOverlayStore | null
): PartitionOverlay {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !store) {
    return emptyOverlay(baseLoad)
  }
  const hasHostGenerationsApi = store.getPtyBindingGenerations !== undefined
  const hostGenerations = store.getPtyBindingGenerations?.(hostId)
  const hasHeldLayoutsApi = store.getHeldLayouts !== undefined
  const held = store.getHeldLayouts?.(hostId)
  const mayHaveGenerations =
    store.getPtyBindingGeneration !== undefined &&
    (hasHostGenerationsApi
      ? hostGenerations !== undefined && hostGenerations.size > 0
      : store.getPtyBindingGenerationVersion?.(hostId) !== 0)
  const heldEntries = hasHeldLayoutsApi && held ? Object.entries(held) : []
  const transientKeys = hasHeldLayoutsApi ? (baseLoad.refs?.transientTabKeys ?? null) : EMPTY_SET
  if (
    !mayHaveGenerations &&
    heldEntries.length === 0 &&
    transientKeys !== null &&
    transientKeys.size === 0
  ) {
    return emptyOverlay(baseLoad)
  }

  // Legacy surface tombstones retire panes after loadWorkspace/loadLeaves; fall back directly for exact parity.
  if (hasEntries(session.terminalSurfaceTombstonesByPaneKey)) {
    recordLayoutFallback('runtime_overlay.tombstone_whole_load')
    const fallbackLoaded = loadWorkspaceLayoutWithoutReport(
      hostId,
      session,
      runtimeLayoutLoadContext(store, hostId)
    )
    return {
      isEmpty: false,
      fallbackLoaded,
      overlaidKeys: new Set(Object.keys(fallbackLoaded.layout.workspaces)),
      loneEmptyGroupKeys: EMPTY_KEYS,
      overlayWorkspace: (key) => fallbackLoaded.layout.workspaces[key],
      materializeLoaded: () => fallbackLoaded
    }
  }

  const overlaidKeys = new Set<string>()
  const loneEmptyGroupKeys: string[] = []
  const loneEmptyGroupKeySet = new Set<string>()
  if (mayHaveGenerations) {
    collectGenerationOverlayKeys(hostId, baseLoad, store, hostGenerations, overlaidKeys)
  }
  for (const [wsKey, entry] of heldEntries) {
    if (hasWorkspaceInLoad(baseLoad, wsKey)) {
      overlaidKeys.add(wsKey)
    } else if (entry.emptyGroups?.[0] && !entry.emptyGroups[0].split) {
      loneEmptyGroupKeys.push(wsKey)
      loneEmptyGroupKeySet.add(wsKey)
    }
  }
  if (transientKeys !== null) {
    transientKeys.forEach((wsKey) => overlaidKeys.add(wsKey))
  } else {
    recordLayoutFallback('runtime_overlay.unindexed_scan')
    for (const [wsKey, ws] of Object.entries(baseLoad.loaded.layout.workspaces)) {
      if (hasTransientContentTab(ws)) {
        overlaidKeys.add(wsKey)
      }
    }
  }
  if (overlaidKeys.size === 0 && loneEmptyGroupKeys.length === 0) {
    return emptyOverlay(baseLoad)
  }

  const computeOutcome = (
    key: string,
    providedBase?: WorkspaceLayout
  ): OverlayWorkspaceOutcome | undefined => {
    if (loneEmptyGroupKeySet.has(key)) {
      return { workspace: buildLoneEmptyGroupWorkspace(session, baseLoad, key, held![key]!) }
    }
    const baseWs = providedBase ?? workspaceFromPartitionLoad(baseLoad, key)
    if (!baseWs || !overlaidKeys.has(key)) {
      return baseWs ? { workspace: baseWs } : undefined
    }
    const heldEntry = hasHeldLayoutsApi ? held?.[key] : undefined
    let outcome: OverlayWorkspaceOutcome = { workspace: baseWs }
    if (hasHeldLayoutsApi && hasTransientContentTab(baseWs)) {
      outcome = pruneTransientTabsInWorkspace(hostId, session, key, baseWs, heldEntry, () =>
        runtimeLayoutLoadContext(store, hostId)
      )
      if (outcome.sliceLoaded) {
        return outcome
      }
    }
    let next = outcome.workspace
    if (hasHeldLayoutsApi && heldEntry) {
      next = applyEditorViewsAndEmptyGroups(hostId, session, key, next, heldEntry)
    }
    if (mayHaveGenerations) {
      next = applyPtyGenerations(hostId, session, next, store)
    }
    return next === outcome.workspace ? outcome : { ...outcome, workspace: next }
  }

  let materialized: LoadedWorkspaceLayoutRead | null = null
  return {
    isEmpty: false,
    fallbackLoaded: null,
    overlaidKeys,
    loneEmptyGroupKeys,
    overlayWorkspace: (key, baseWorkspace) => computeOutcome(key, baseWorkspace)?.workspace,
    materializeLoaded: (previous) => {
      if (materialized) {
        return materialized
      }
      const base = baseLoad.loaded
      let workspaces: Record<string, WorkspaceLayout> | null = null
      let lastFocusedAt: LoadedWorkspaceLayoutRead['desktopView']['lastFocusedAt'] | null = null
      let tabLabels: LoadedWorkspaceLayoutRead['facts']['tabLabels'] | null = null
      const defineWorkspace = (key: string, value: WorkspaceLayout) =>
        Object.defineProperty((workspaces ??= { ...base.layout.workspaces }), key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true
        })
      for (const key of overlaidKeys) {
        const baseWs = base.layout.workspaces[key]
        const outcome = baseWs ? computeOutcome(key, baseWs) : undefined
        if (!baseWs || !outcome) {
          continue
        }
        if (outcome.workspace !== baseWs) {
          defineWorkspace(key, outcome.workspace)
        }
        ;({ lastFocusedAt, tabLabels } = patchBesideOverlay(
          base,
          key,
          outcome,
          lastFocusedAt,
          tabLabels
        ))
      }
      for (const key of loneEmptyGroupKeys) {
        defineWorkspace(key, buildLoneEmptyGroupWorkspace(session, baseLoad, key, held![key]!))
      }
      if (!workspaces && !lastFocusedAt && !tabLabels) {
        return (materialized = base)
      }
      const overlaid: LoadedWorkspaceLayoutRead = {
        layout: workspaces ? { hostId: base.layout.hostId, workspaces } : base.layout,
        desktopView: lastFocusedAt ? { ...base.desktopView, lastFocusedAt } : base.desktopView,
        facts: tabLabels ? { ...base.facts, tabLabels } : base.facts
      }
      if (previous && previous.loaded !== overlaid && previous.changedKeys !== null) {
        recordPartialReloadDelta(overlaid, {
          previous: previous.loaded,
          keys: previous.changedKeys,
          moved: false
        })
      }
      return (materialized = overlaid)
    }
  }
}
