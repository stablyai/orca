import {
  createActivityStampCursor,
  type WorkspaceActivityStampSlots
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { LineageState } from '../activity/worktree-agent-rows-projection'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { HostScopedWorktreeKey } from '../../../../../../shared/worktree/host-qualified-identity'
import { getWorktreeIdFromHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  isLineageRange,
  type WorktreeLineageSource,
  type WorktreeLineageTree
} from '../../../../../../shared/sidebar-list/worktree-lineage-range'
import {
  createLineageRangeAggregate,
  type LineageRangeAggregate
} from '../../../../../../shared/sidebar-list/lineage-range-aggregate'
import type { SlotTarget } from './worktree-card-slot-targets'
import {
  toLineageSlotRecord,
  mergeRecord,
  type LineageSlotRecord
} from './worktree-card-slot-summary'
import {
  slotSnapshot,
  changedSlotWorkspaces,
  type SlotSnapshot
} from './worktree-card-slot-invalidation'
import { createStaleSlotSet, type StaleSlotSet } from './worktree-card-slot-stale-set'

type SlotTree = WorktreeLineageTree | readonly HostScopedWorktreeKey[]
type SummaryState = LineageState & WorkspaceActivityStampSlots

export type WorkspaceSlot = {
  targets: SlotTarget[]
  record: LineageSlotRecord
  latestAt: number | null
}
/**
 * Lineage rollups read one parent's preorder descendant range. Slots refresh lazily: a structural
 * change only marks the tree stale, and each read projects just the stale slots inside the range
 * it asks for, so a parent with one child costs one projection even in a thousand-row section.
 */
export function createLineageSlotReader(
  ownSlot: (
    state: SummaryState,
    identity: HostScopedWorktreeKey,
    fallback?: Worktree
  ) => WorkspaceSlot,
  withLiveStamp: (
    state: WorkspaceActivityStampSlots,
    identity: HostScopedWorktreeKey,
    slot: WorkspaceSlot
  ) => WorkspaceSlot
) {
  type SlotAggregate = { record: LineageSlotRecord; latestAt: number | null }
  type TreeSlots = {
    worktreeChanges: ReturnType<typeof createActivityStampCursor>
    folderChanges: ReturnType<typeof createActivityStampCursor>
    snapshot: SlotSnapshot
    own: (WorkspaceSlot | undefined)[]
    aggregate: LineageRangeAggregate<SlotAggregate>
    /** Slots to re-project before reading; reads find them without scanning their range. */
    stale: StaleSlotSet
    indicesById: Map<string, number[]>
    /** How many of the tree's in-place row replacements are already marked stale. */
    replacementsSeen: number
  }
  const treeSlots = new WeakMap<SlotTree, TreeSlots>()
  const emptyAggregate = (): SlotAggregate => ({ record: toLineageSlotRecord([]), latestAt: null })
  function combineSlots(left: SlotAggregate, right: SlotAggregate): SlotAggregate {
    const record = { ...left.record }
    mergeRecord(record, right.record)
    return { record, latestAt: Math.max(left.latestAt ?? 0, right.latestAt ?? 0) || null }
  }

  /** Brings the tree's bookkeeping up to the current snapshot without projecting any slot. */
  function syncTree(state: SummaryState, tree: SlotTree): TreeSlots {
    const snapshot = slotSnapshot(state)
    const cached = treeSlots.get(tree)
    const identities = 'identities' in tree ? tree.identities : tree
    const replacements = 'replacedRows' in tree ? tree.replacedRows : undefined
    if (cached && replacements && cached.replacementsSeen < replacements.length) {
      // A reused tree's fallback rows changed; only those slots may project differently.
      for (let step = cached.replacementsSeen; step < replacements.length; step++) {
        for (const index of replacements[step]!) {
          cached.own[index] = undefined
          cached.stale.mark(index)
        }
      }
      cached.replacementsSeen = replacements.length
    }
    if (cached) {
      const mark = (key: string): void => {
        for (const index of cached.indicesById.get(getWorktreeIdFromHostIdentity(key)) ?? []) {
          if (identities[index] === key) {
            cached.stale.mark(index)
          }
        }
      }
      const worktrees = cached.worktreeChanges(state.worktreeActivityStamps, mark)
      const folders = cached.folderChanges(state.folderActivityStamps, mark)
      if (!worktrees || !folders) {
        cached.stale.markAll()
      }
    }
    if (cached?.snapshot === snapshot) {
      return cached
    }
    if (cached) {
      const changed = changedSlotWorkspaces(cached.snapshot, snapshot)
      if (changed) {
        for (const id of changed) {
          for (const index of cached.indicesById.get(id) ?? []) {
            cached.own[index] = undefined
            cached.stale.mark(index)
          }
        }
      } else {
        cached.own.fill(undefined)
        cached.stale.markAll()
      }
      cached.snapshot = snapshot
      return cached
    }
    const size = identities.length
    const stale = createStaleSlotSet(size)
    stale.markAll()
    const indicesById = new Map<string, number[]>()
    identities.forEach((identity, index) => {
      const id = getWorktreeIdFromHostIdentity(identity)
      const indices = indicesById.get(id) ?? []
      indices.push(index)
      indicesById.set(id, indices)
    })
    const result: TreeSlots = {
      worktreeChanges: createActivityStampCursor(state.worktreeActivityStamps),
      folderChanges: createActivityStampCursor(state.folderActivityStamps),
      snapshot,
      own: Array.from<WorkspaceSlot | undefined>({ length: size }),
      aggregate: createLineageRangeAggregate(
        Array.from({ length: size }, emptyAggregate),
        emptyAggregate,
        combineSlots
      ),
      stale,
      indicesById,
      replacementsSeen: replacements?.length ?? 0
    }
    treeSlots.set(tree, result)
    return result
  }

  /**
   * Re-projects only the stale slots in [start, end), batching each contiguous run into one
   * aggregate update. Finding them costs O(k log N) for k stale slots, independent of range size.
   */
  function refreshRange(
    state: SummaryState,
    tree: SlotTree,
    start: number,
    end: number
  ): TreeSlots {
    const slots = syncTree(state, tree)
    const identities = 'identities' in tree ? tree.identities : tree
    const staleIndices: number[] = []
    slots.stale.forEachStale(start, end, (index) => staleIndices.push(index))
    let runStart = -1
    let run: WorkspaceSlot[] = []
    const flush = (): void => {
      if (run.length > 0) {
        slots.aggregate.updateRun(runStart, run)
        run = []
      }
    }
    for (const index of staleIndices) {
      if (run.length > 0 && index !== runStart + run.length) {
        flush()
      }
      if (run.length === 0) {
        runStart = index
      }
      const identity = identities[index]!
      // Stamp-only changes reuse the structural projection, including its original times.
      const own =
        slots.own[index] ??
        ownSlot(state, identity, 'worktrees' in tree ? tree.worktrees[index] : undefined)
      slots.own[index] = own
      slots.stale.clear(index)
      run.push(withLiveStamp(state, identity, own))
    }
    flush()
    return slots
  }

  /** The descendants' own slots, fresh for the current snapshot. */
  function descendantSlots(
    state: SummaryState,
    tree: WorktreeLineageTree,
    index: number
  ): WorkspaceSlot[] {
    const end = tree.ends[index]!
    if (end <= index + 1) {
      return []
    }
    const slots = refreshRange(state, tree, index + 1, end)
    return Array.from({ length: end - index - 1 }, (_, offset) => slots.own[index + 1 + offset]!)
  }

  /** Range queries and localized updates merge O(log N) records, without reprojecting siblings. */
  function descendantSlot(state: SummaryState, source: WorktreeLineageSource): SlotAggregate {
    // Attached cards pass a flat list containing just the descendants.
    const tree = isLineageRange(source) ? source.tree : source
    const start = isLineageRange(source) ? source.index + 1 : 0
    const end = start + source.length
    if (end <= start) {
      return emptyAggregate()
    }
    return refreshRange(state, tree, start, end).aggregate.read(start, end)
  }

  return { descendantSlots, descendantSlot }
}
