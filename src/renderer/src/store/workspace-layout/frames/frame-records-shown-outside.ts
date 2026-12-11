import { ReverseIndexedMap } from '../../../../../shared/collections/reverse-indexed-map'
import {
  recordLayoutFallback,
  type LayoutFallbackCounterName
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  verifyShownEditorEntityOutsideOracle,
  verifyShownOutsideOracle
} from '@/runtime/workspace-layout/testing/renderer-open-files-oracle-harness'
import { readRecordChanges } from '../../record-transitions/keyed-record-change-reads'
import { isEditorTabContentType } from '../../slices/editor/tabs/editor-tab-content-type'

type RecordBucketMap<T> = Readonly<Record<string, readonly T[]>>
type BucketReverseIndex<T> = ReverseIndexedMap<string, readonly T[], string>

type IndexSlot<T> = {
  record: RecordBucketMap<T>
  index: BucketReverseIndex<T>
}

const MAX_RECORD_INDEX_SLOTS = 4

function sameArrayRef<T>(prev: readonly T[], next: readonly T[]): boolean {
  return prev === next
}

function isEmptyRecord(record: Record<string, unknown>): boolean {
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return false
    }
  }
  return true
}

class WorkspaceBucketReverseIndex<T> {
  private readonly slots: IndexSlot<T>[] = []

  constructor(
    private readonly extractIds: (records: readonly T[]) => Iterable<string>,
    private readonly fallbackCounter: LayoutFallbackCounterName,
    private readonly maxSlots = MAX_RECORD_INDEX_SLOTS
  ) {}

  private promote(index: number): IndexSlot<T> {
    const slot = this.slots[index]!
    for (let i = index; i > 0; i -= 1) {
      this.slots[i] = this.slots[i - 1]!
    }
    this.slots[0] = slot
    return slot
  }

  /** Advance an already-warm slot along annotated writes so long quiet streaks never outgrow MAX_CHAIN. */
  advanceIfAddressed(byWorkspace: RecordBucketMap<T>): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i]!.record === byWorkspace) {
        this.promote(i)
        return
      }
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!
      const changes = readRecordChanges(byWorkspace, slot.record)
      if (changes === null) {
        this.promote(i)
        return
      }
      if (changes.kind === 'addressed') {
        this.applyChangedKeys(slot.index, byWorkspace, changes.keys)
        slot.record = byWorkspace
        this.promote(i)
        return
      }
    }
    if (isEmptyRecord(byWorkspace)) {
      if (this.slots.length >= this.maxSlots) {
        this.slots.pop()
      }
      this.slots.unshift({ record: byWorkspace, index: this.buildFresh(byWorkspace) })
    }
  }

  sync(byWorkspace: RecordBucketMap<T>): BucketReverseIndex<T> {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return this.buildFresh(byWorkspace)
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i]!.record === byWorkspace) {
        return this.promote(i).index
      }
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!
      const changes = readRecordChanges(byWorkspace, slot.record)
      if (changes === null) {
        return this.promote(i).index
      }
      if (changes.kind === 'addressed') {
        this.applyChangedKeys(slot.index, byWorkspace, changes.keys)
        slot.record = byWorkspace
        return this.promote(i).index
      }
    }
    const keys = Object.keys(byWorkspace)
    if (keys.length > 0) {
      recordLayoutFallback(this.fallbackCounter)
    }
    const index = this.buildFresh(byWorkspace)
    if (this.slots.length >= this.maxSlots) {
      this.slots.pop()
    }
    this.slots.unshift({ record: byWorkspace, index })
    return index
  }

  private applyChangedKeys(
    index: BucketReverseIndex<T>,
    byWorkspace: RecordBucketMap<T>,
    changedKeys: Iterable<string>
  ): void {
    for (const key of changedKeys) {
      if (Object.hasOwn(byWorkspace, key)) {
        const records = byWorkspace[key]
        if (records && records.length > 0) {
          index.set(key, records)
          continue
        }
      }
      index.delete(key)
    }
  }

  private buildFresh(byWorkspace: RecordBucketMap<T>): BucketReverseIndex<T> {
    const index: BucketReverseIndex<T> = new ReverseIndexedMap(this.extractIds, sameArrayRef)
    for (const [key, records] of Object.entries(byWorkspace)) {
      if (records.length > 0) {
        index.set(key, records)
      }
    }
    return index
  }
}

const recordIdIndex = new WorkspaceBucketReverseIndex<{ id: string }>(
  (records) => records.map((record) => record.id),
  'renderer_frame.shown_outside_full_scan'
)

const editorEntityIndex = new WorkspaceBucketReverseIndex<Tab>(
  (tabs) => {
    const entities: string[] = []
    for (const tab of tabs) {
      if (isEditorTabContentType(tab.contentType)) {
        entities.push(tab.entityId)
      }
    }
    return entities
  },
  'renderer_frame.unframed_entities_full_scan',
  2
)

function hasOwnerOutside<T>(
  index: BucketReverseIndex<T>,
  id: string,
  keySet: ReadonlySet<string>
): boolean {
  for (const owner of index.keysFor(id)) {
    if (!keySet.has(owner)) {
      return true
    }
  }
  return false
}

/** Keep warm reverse indexes advancing across annotated frame writes without eager cold scans. */
export function advanceFrameOutsideIndexesIfWarm(state: {
  readonly tabsByWorktree: RecordBucketMap<{ id: string }>
  readonly browserTabsByWorktree: RecordBucketMap<{ id: string }>
  readonly unifiedTabsByWorktree: RecordBucketMap<Tab>
}): void {
  recordIdIndex.advanceIfAddressed(state.tabsByWorktree)
  recordIdIndex.advanceIfAddressed(state.browserTabsByWorktree)
  editorEntityIndex.advanceIfAddressed(state.unifiedTabsByWorktree)
}

/** Ids of records the store shows outside `keys`, resolved incrementally via `readRecordChanges`. */
export function shownOutside<T extends { id: string }>(
  byWorkspace: Readonly<Record<string, readonly T[]>>,
  keys: readonly string[]
): (id: string) => boolean {
  let keySet: Set<string> | null = null
  let index: BucketReverseIndex<{ id: string }> | null = null
  return (id) => {
    if (!index) {
      keySet = new Set(keys)
      index = recordIdIndex.sync(byWorkspace)
    }
    const result = hasOwnerOutside(index, id, keySet!)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyShownOutsideOracle(byWorkspace, keys, id, result)
    }
    return result
  }
}

/** Editor entity ids shown in unframed workspaces, resolved incrementally via `readRecordChanges`. */
export function shownEditorEntityOutside(
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>,
  keys: readonly string[]
): (entityId: string) => boolean {
  let keySet: Set<string> | null = null
  let index: BucketReverseIndex<Tab> | null = null
  return (entityId) => {
    if (!index) {
      keySet = new Set(keys)
      index = editorEntityIndex.sync(unifiedTabsByWorktree)
    }
    const result = hasOwnerOutside(index, entityId, keySet!)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyShownEditorEntityOutsideOracle(unifiedTabsByWorktree, keys, entityId, result)
    }
    return result
  }
}
