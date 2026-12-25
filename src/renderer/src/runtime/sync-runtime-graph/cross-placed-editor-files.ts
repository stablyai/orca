import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  pendingEntityWorkspaceIds,
  pendingTabRevision
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '@/store/types'
import type { OpenFileIndexes } from './types'

export type PlacementOpenFileIndexes = OpenFileIndexes & {
  crossPlacedWorkspaces: ReadonlySet<string>
}

const EMPTY_CROSS_PLACED_WORKSPACES: ReadonlySet<string> = new Set<string>()
const EMPTY_ENTITY_IDS: readonly string[] = []
const emptyPlacementFileIndexes = new WeakMap<OpenFileIndexes, PlacementOpenFileIndexes>()

type EditorPlacementLedger = {
  source: WeakRef<AppState['unifiedTabsByWorktree']>
  entitiesByWorkspace: Map<string, readonly string[]>
  workspacesByEntityId: Map<string, Set<string>>
  revision: number
}

let placementLedger: EditorPlacementLedger | null = null
let lastResult: {
  indexes: OpenFileIndexes
  placementRevision: number
  pendingRevision: number
  projection: PlacementOpenFileIndexes
} | null = null

function extractWorkspaceEditorEntities(
  tabs: readonly AppState['unifiedTabsByWorktree'][string][number][] | undefined
): readonly string[] {
  if (!tabs || tabs.length === 0) {
    return EMPTY_ENTITY_IDS
  }
  let entities: Set<string> | null = null
  for (const tab of tabs) {
    if (isEditorTabContentType(tab.contentType)) {
      entities ??= new Set()
      entities.add(tab.entityId)
    }
  }
  return entities ? [...entities] : EMPTY_ENTITY_IDS
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

function buildEditorPlacementLedger(
  tabs: AppState['unifiedTabsByWorktree'],
  revision: number
): EditorPlacementLedger {
  const entitiesByWorkspace = new Map<string, readonly string[]>()
  const workspacesByEntityId = new Map<string, Set<string>>()
  for (const [workspaceId, rows] of Object.entries(tabs)) {
    const entities = extractWorkspaceEditorEntities(rows)
    if (entities.length === 0) {
      continue
    }
    entitiesByWorkspace.set(workspaceId, entities)
    for (const entityId of entities) {
      let owners = workspacesByEntityId.get(entityId)
      if (!owners) {
        owners = new Set()
        workspacesByEntityId.set(entityId, owners)
      }
      owners.add(workspaceId)
    }
  }
  return { source: new WeakRef(tabs), entitiesByWorkspace, workspacesByEntityId, revision }
}

function advanceEditorPlacementLedger(
  tabs: AppState['unifiedTabsByWorktree']
): EditorPlacementLedger {
  const prev = placementLedger
  const prevSource = prev?.source.deref()
  if (prev && prevSource === tabs) {
    return prev
  }
  if (prev && prevSource) {
    const changes = readRecordChanges(tabs, prevSource)
    if (changes?.kind === 'addressed') {
      let changed = false
      for (const workspaceId of changes.keys) {
        const before = prev.entitiesByWorkspace.get(workspaceId) ?? EMPTY_ENTITY_IDS
        const after = Object.hasOwn(tabs, workspaceId)
          ? extractWorkspaceEditorEntities(tabs[workspaceId])
          : EMPTY_ENTITY_IDS
        if (sameIds(before, after)) {
          continue
        }
        changed = true
        for (const entityId of before) {
          const owners = prev.workspacesByEntityId.get(entityId)
          if (owners) {
            owners.delete(workspaceId)
            if (owners.size === 0) {
              prev.workspacesByEntityId.delete(entityId)
            }
          }
        }
        if (after.length > 0) {
          prev.entitiesByWorkspace.set(workspaceId, after)
          for (const entityId of after) {
            let owners = prev.workspacesByEntityId.get(entityId)
            if (!owners) {
              owners = new Set()
              prev.workspacesByEntityId.set(entityId, owners)
            }
            owners.add(workspaceId)
          }
        } else {
          prev.entitiesByWorkspace.delete(workspaceId)
        }
      }
      prev.source = new WeakRef(tabs)
      if (changed) {
        prev.revision += 1
      }
      return prev
    }
  }
  const rebuilt = buildEditorPlacementLedger(tabs, (prev?.revision ?? 0) + 1)
  placementLedger = rebuilt
  return rebuilt
}

/** Preserve legacy tabless publication, excluding only content placed exclusively elsewhere. */
export function excludeCrossPlacedEditorFiles(
  indexes: OpenFileIndexes,
  tabs: AppState['unifiedTabsByWorktree']
): PlacementOpenFileIndexes {
  if (indexes.byWorktreeAndId.size === 0) {
    let empty = emptyPlacementFileIndexes.get(indexes)
    if (!empty) {
      empty = { ...indexes, crossPlacedWorkspaces: EMPTY_CROSS_PLACED_WORKSPACES }
      emptyPlacementFileIndexes.set(indexes, empty)
    }
    return empty
  }
  const ledger = advanceEditorPlacementLedger(tabs)
  const pendingRev = pendingTabRevision()
  if (
    lastResult &&
    lastResult.indexes === indexes &&
    lastResult.placementRevision === ledger.revision &&
    lastResult.pendingRevision === pendingRev
  ) {
    return lastResult.projection
  }
  const placements = ledger.workspacesByEntityId
  const crossPlacedWorkspaces = new Set<string>()
  let result: PlacementOpenFileIndexes = { ...indexes, crossPlacedWorkspaces }
  for (const [owner, files] of indexes.byWorktreeAndId) {
    const excluded = [...files.keys()].filter((id) => {
      const workspaces = new Set([...(placements.get(id) ?? []), ...pendingEntityWorkspaceIds(id)])
      for (const workspaceId of workspaces) {
        if (workspaceId !== owner && !indexes.byWorktreeAndId.get(workspaceId)?.has(id)) {
          crossPlacedWorkspaces.add(workspaceId)
        }
      }
      return workspaces.size > 0 && !workspaces.has(owner)
    })
    if (!excluded.length) {
      continue
    }
    if (result.byWorktreeAndId === indexes.byWorktreeAndId) {
      result = {
        byWorktreeAndId: new Map(indexes.byWorktreeAndId),
        idsByWorktree: new Map(indexes.idsByWorktree),
        crossPlacedWorkspaces
      }
    }
    const remaining = new Map(files)
    for (const id of excluded) {
      remaining.delete(id)
    }
    result.byWorktreeAndId.set(owner, remaining)
    result.idsByWorktree.set(owner, [...remaining.keys()])
  }
  lastResult = {
    indexes,
    placementRevision: ledger.revision,
    pendingRevision: pendingRev,
    projection: result
  }
  return result
}
