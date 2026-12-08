// Per-partition incremental index of row homes and leaf counts for the window's saved layout copy.

import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { normalizeTerminalLayoutPtyOwnership } from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'

const SEAM_WORKSPACE_KEYED_FIELDS = [
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
] as const

const SEAM_ROW_KEYED_FIELDS = ['terminalLayoutsByTabId'] as const

const WORKSPACE_KEYED_FIELDS = /* @__PURE__ */ new Set<string>(SEAM_WORKSPACE_KEYED_FIELDS)
const ROW_KEYED_FIELDS = /* @__PURE__ */ new Set<string>(SEAM_ROW_KEYED_FIELDS)

function ownEntry<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function leafIdsForLayout(layout: TerminalLayoutSnapshot): string[] {
  return collectLayoutLeafIdsInOrder(normalizeTerminalLayoutPtyOwnership(layout).snapshot.root)
}

/**
 * Keeps row-to-workspace lookup and cross-workspace collision checks O(changed keys) per save
 * without scanning all ~1,900 workspaces on every debounced write.
 */
/** Notify `beforeMutate` with the union of directly changed workspaces and previous row homes. */
function notifyBeforeMutate(
  beforeMutate: ((workspaces: ReadonlySet<string>, index: PartitionSaveIndex) => void) | undefined,
  changed: ReadonlySet<string>,
  prevHomes: ReadonlyMap<string, readonly string[]> | null,
  index: PartitionSaveIndex
): void {
  if (!beforeMutate) {
    return
  }
  const prevWorkspaces = new Set(changed)
  if (prevHomes) {
    for (const homes of prevHomes.values()) {
      for (const home of homes) {
        prevWorkspaces.add(home)
      }
    }
  }
  if (prevWorkspaces.size > 0) {
    beforeMutate(prevWorkspaces, index)
  }
}

export class PartitionSaveIndex {
  readonly rowHomes = new Map<string, Set<string>>()
  readonly duplicateRowWorkspaces = new Set<string>()
  private readonly rowLeaves = new Map<string, readonly string[] | null>()
  private readonly leafCount = new Map<string, number>()
  private _sharedRowCount = 0
  private _legacyRowCount = 0
  private _duplicateLeafCount = 0
  private dirty = true

  get sharedRowCount(): number {
    return this._sharedRowCount
  }

  get legacyRowCount(): number {
    return this._legacyRowCount
  }

  get duplicateLeafCount(): number {
    return this._duplicateLeafCount
  }

  markDirty(): void {
    this.dirty = true
  }

  private clear(): void {
    this.rowHomes.clear()
    this.duplicateRowWorkspaces.clear()
    this.rowLeaves.clear()
    this.leafCount.clear()
    this._sharedRowCount = 0
    this._legacyRowCount = 0
    this._duplicateLeafCount = 0
  }

  private addRowLeaves(
    rowId: string,
    layouts: WorkspaceSessionPatch['terminalLayoutsByTabId']
  ): void {
    const stored = ownEntry(layouts, rowId)
    if (!stored) {
      this.rowLeaves.set(rowId, null)
      this._legacyRowCount += 1
      return
    }
    const leaves = leafIdsForLayout(stored)
    this.rowLeaves.set(rowId, leaves)
    for (const leafId of leaves) {
      const next = (this.leafCount.get(leafId) ?? 0) + 1
      this.leafCount.set(leafId, next)
      if (next === 2) {
        this._duplicateLeafCount += 1
      }
    }
  }

  private removeRowLeaves(rowId: string): void {
    const prev = this.rowLeaves.get(rowId)
    if (prev === undefined) {
      return
    }
    this.rowLeaves.delete(rowId)
    if (prev === null) {
      this._legacyRowCount -= 1
      return
    }
    for (const leafId of prev) {
      const next = (this.leafCount.get(leafId) ?? 0) - 1
      if (next === 1) {
        this._duplicateLeafCount -= 1
      }
      if (next <= 0) {
        this.leafCount.delete(leafId)
      } else {
        this.leafCount.set(leafId, next)
      }
    }
  }

  private addWorkspaceRows(
    key: string,
    rows: readonly TerminalTab[],
    layouts: WorkspaceSessionPatch['terminalLayoutsByTabId']
  ): void {
    const seen = new Set<string>()
    let hasDuplicate = false
    for (const row of rows) {
      if (seen.has(row.id)) {
        hasDuplicate = true
        continue
      }
      seen.add(row.id)
      let homes = this.rowHomes.get(row.id)
      if (!homes) {
        homes = new Set([key])
        this.rowHomes.set(row.id, homes)
        this.addRowLeaves(row.id, layouts)
      } else if (!homes.has(key)) {
        if (homes.size === 1) {
          this._sharedRowCount += 1
        }
        homes.add(key)
      }
    }
    if (hasDuplicate) {
      this.duplicateRowWorkspaces.add(key)
    } else {
      this.duplicateRowWorkspaces.delete(key)
    }
  }

  private removeWorkspaceRows(key: string, rows: readonly TerminalTab[]): void {
    this.duplicateRowWorkspaces.delete(key)
    const seen = new Set<string>()
    for (const row of rows) {
      if (seen.has(row.id)) {
        continue
      }
      seen.add(row.id)
      const homes = this.rowHomes.get(row.id)
      if (!homes || !homes.delete(key)) {
        continue
      }
      if (homes.size === 1) {
        this._sharedRowCount -= 1
      } else if (homes.size === 0) {
        this.rowHomes.delete(row.id)
        this.removeRowLeaves(row.id)
      }
    }
  }

  private collectRowHomes(rowIds: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const rowId of rowIds) {
      const homes = this.rowHomes.get(rowId)
      if (homes && homes.size > 0) {
        out.set(rowId, [...homes])
      }
    }
    return out
  }

  private addChangedRowHomes(
    rowIds: readonly string[],
    previousHomesByRow: ReadonlyMap<string, string[]> | null,
    changed: Set<string>
  ): boolean {
    for (const rowId of rowIds) {
      const prevHomes = previousHomesByRow?.get(rowId)
      const nextHomes = this.rowHomes.get(rowId)
      if ((!prevHomes || prevHomes.length === 0) && (!nextHomes || nextHomes.size === 0)) {
        return false
      }
      for (const home of prevHomes ?? []) {
        changed.add(home)
      }
      for (const home of nextHomes ?? []) {
        changed.add(home)
      }
    }
    return true
  }

  ensureBuilt(copy: WorkspaceSessionPatch): void {
    if (!this.dirty) {
      return
    }
    recordLayoutFallback('renderer_save.partition_index_rebuild')
    this.clear()
    for (const [key, rows] of ownWorkspaceEntries(copy.tabsByWorktree ?? {})) {
      this.addWorkspaceRows(key, rows, copy.terminalLayoutsByTabId)
    }
    this.dirty = false
  }

  /**
   * Advance the index for an entries save and resolve the changed workspaces (matching `viewRecordWorkspacesOf`).
   * Reads prior row homes before applying `tabsByWorktree` updates so removed rows still map to their workspace.
   */
  applyEntriesAndResolveWorkspaces(
    previous: WorkspaceSessionPatch | undefined,
    slice: WorkspaceSessionPatch,
    copy: WorkspaceSessionPatch,
    patch: WorkspaceSessionEntriesPatch,
    beforeMutate?: (workspaces: ReadonlySet<string>, index: PartitionSaveIndex) => void
  ): Set<string> | null {
    const wholeLayoutField = Object.keys(patch.fields).some(
      (field) => WORKSPACE_KEYED_FIELDS.has(field) || ROW_KEYED_FIELDS.has(field)
    )
    const tabsEntries = patch.entries.tabsByWorktree
    const layoutEntries = patch.entries.terminalLayoutsByTabId
    const canUpdateIncremental =
      previous !== undefined ||
      ((slice.tabsByWorktree === undefined || tabsEntries !== undefined) &&
        (slice.terminalLayoutsByTabId === undefined || layoutEntries !== undefined))

    if (wholeLayoutField) {
      if (
        patch.fields.tabsByWorktree !== undefined ||
        patch.fields.terminalLayoutsByTabId !== undefined ||
        !canUpdateIncremental
      ) {
        this.markDirty()
      }
      return null
    }

    const changed = new Set<string>(Object.keys(patch.fields.lastVisitedAtByWorktreeId ?? {}))
    const changedRowIds: string[] = []
    for (const [field, diff] of Object.entries(patch.entries)) {
      if (!diff) {
        continue
      }
      const keys = [...Object.keys(diff.set), ...diff.remove]
      if (WORKSPACE_KEYED_FIELDS.has(field) || field === 'lastVisitedAtByWorktreeId') {
        for (const key of keys) {
          changed.add(key)
        }
      } else if (ROW_KEYED_FIELDS.has(field)) {
        changedRowIds.push(...keys)
      }
    }

    if (!canUpdateIncremental) {
      let prevHomes: Map<string, string[]> | null = null
      if (changedRowIds.length > 0) {
        this.ensureBuilt(previous ?? {})
        prevHomes = this.collectRowHomes(changedRowIds)
      }
      notifyBeforeMutate(beforeMutate, changed, prevHomes, this)
      this.markDirty()
      if (changedRowIds.length > 0) {
        this.ensureBuilt(copy)
        if (!this.addChangedRowHomes(changedRowIds, prevHomes, changed)) {
          return null
        }
      }
      return changed
    }

    if (this.dirty && (tabsEntries || layoutEntries || changedRowIds.length > 0)) {
      this.ensureBuilt(previous ?? {})
    }
    const prevHomes = changedRowIds.length > 0 ? this.collectRowHomes(changedRowIds) : null
    notifyBeforeMutate(beforeMutate, changed, prevHomes, this)

    if (tabsEntries) {
      for (const key of new Set([...Object.keys(tabsEntries.set), ...tabsEntries.remove])) {
        const prevRows = ownEntry(previous?.tabsByWorktree, key)
        if (prevRows) {
          this.removeWorkspaceRows(key, prevRows)
        }
        const nextRows = ownEntry(copy.tabsByWorktree, key)
        if (nextRows) {
          this.addWorkspaceRows(key, nextRows, copy.terminalLayoutsByTabId)
        }
      }
    }

    if (layoutEntries) {
      for (const rowId of [...Object.keys(layoutEntries.set), ...layoutEntries.remove]) {
        if (this.rowHomes.has(rowId)) {
          this.removeRowLeaves(rowId)
          this.addRowLeaves(rowId, copy.terminalLayoutsByTabId)
        }
      }
    }

    if (changedRowIds.length > 0 && !this.addChangedRowHomes(changedRowIds, prevHomes, changed)) {
      return null
    }
    return changed
  }
}
