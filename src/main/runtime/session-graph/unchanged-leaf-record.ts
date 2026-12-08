// A graph sync keeps a pane's record when it would rebuild it field for field, so unchanged panes allocate nothing.

import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { buildSyncedLeafRecord, type SyncLeafRecordInput } from './sync-leaf-record'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import {
  verifyLeafKeyCache,
  verifyLeafRecordReuse
} from '../terminal/surface/graph-sync-cache-oracle'

type CarriedTailField =
  | 'lastOutputAt'
  | 'lastExitCode'
  | 'lastExitCause'
  | 'tailBuffer'
  | 'tailTranscriptBuffer'
  | 'tailTranscriptChars'
  | 'tailPartialLine'
  | 'tailPendingAnsi'
  | 'tailRedrawCursor'
  | 'tailTruncated'
  | 'tailLinesTotal'
  | 'waitBlockedAt'
  | 'lastAgentStatus'
  | 'lastAgentStatusObservedLive'
  | 'lastOscTitle'
  | 'lastOscTitleAt'

/** Carried tail fields a sync fills with null when missing; the rest get a non-null default. */
const NULL_DEFAULT_TAIL_FIELDS = [
  'lastOutputAt',
  'lastExitCode',
  'lastExitCause',
  'tailRedrawCursor',
  'waitBlockedAt',
  'lastAgentStatus',
  'lastOscTitle',
  'lastOscTitleAt'
] as const satisfies readonly CarriedTailField[]

const VALUE_DEFAULT_TAIL_FIELDS = [
  'tailBuffer',
  'tailTranscriptBuffer',
  'tailTranscriptChars',
  'tailPartialLine',
  'tailPendingAnsi',
  'tailTruncated',
  'tailLinesTotal',
  'lastAgentStatusObservedLive'
] as const satisfies readonly CarriedTailField[]

/** A graph leaf's own fields, which a rebuild copies as they are. */
const LEAF_FIELDS = [
  'tabId',
  'worktreeId',
  'leafId',
  'paneRuntimeId',
  'paneTitle',
  'paneTitleAuthoritativeRevision',
  'title',
  'parked'
] as const satisfies readonly (keyof RuntimeSyncedLeaf)[]

/** Every field a rebuilt record holds: the leaf's own, the derived ones and the carried tail. */
let cachedRecordFields: Set<string> | null = null

function recordFields(): Set<string> {
  cachedRecordFields ??= new Set<string>([
    ...LEAF_FIELDS,
    'ptyId',
    'ptyGeneration',
    'connected',
    'writable',
    'paneTitleUpdatedAt',
    // Carried as is from the record itself, null included.
    'tailPreview',
    ...NULL_DEFAULT_TAIL_FIELDS,
    ...VALUE_DEFAULT_TAIL_FIELDS
  ])
  return cachedRecordFields
}

/** Same terminal (so the tail and title stamp carry over from the record itself) and same derived fields. */
function keepsDerivedAndTail(existing: RuntimeLeafRecord, input: SyncLeafRecordInput): boolean {
  const { leaf, existingPty } = input
  if (
    existing.ptyId !== input.ptyId ||
    existing.ptyGeneration !== input.ptyGeneration ||
    existing.connected !== input.connected ||
    existing.writable !== input.writable ||
    existing.paneTitle !== leaf.paneTitle ||
    // A newer title on the terminal's own record replaces the pane's.
    (existingPty !== undefined &&
      (existingPty.lastOscTitleAt ?? -1) > (existing.lastOscTitleAt ?? -1))
  ) {
    return false
  }
  // `?? default` would replace a missing value, or a null one where the default is not null.
  return (
    NULL_DEFAULT_TAIL_FIELDS.every((key) => existing[key] !== undefined) &&
    VALUE_DEFAULT_TAIL_FIELDS.every((key) => existing[key] !== undefined && existing[key] !== null)
  )
}

/** The graph leaf's own fields, none more or fewer; a field this module does not know never matches. */
function sameLeafFields(existing: RuntimeLeafRecord, leaf: RuntimeSyncedLeaf): boolean {
  const fields = recordFields()
  for (const key in leaf) {
    if (!fields.has(key)) {
      return false
    }
  }
  for (const key in existing) {
    if (!fields.has(key)) {
      return false
    }
  }
  return LEAF_FIELDS.every(
    (key) => key in existing === key in leaf && Object.is(existing[key], leaf[key])
  )
}
/** The records a runtime's graph syncs install, by the graph leaf each was built from. */
export class LeafRecordReuse {
  /** Main's republish resends the same leaf objects, so a record built from one is known equal to it. */
  private readonly builtFrom = new WeakMap<RuntimeLeafRecord, RuntimeSyncedLeaf>()
  private readonly keys = new WeakMap<RuntimeSyncedLeaf, string>()
  private processlessChanges: string[] | null = null

  noteProcesslessChange = (leafKey: string): void => {
    ;(this.processlessChanges ??= []).push(leafKey)
  }

  takeProcesslessChanges(): readonly string[] | null {
    const changes = this.processlessChanges
    this.processlessChanges = null
    return changes
  }

  keyOf(leaf: RuntimeSyncedLeaf, make: (tabId: string, leafId: string) => string): string {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return make(leaf.tabId, leaf.leafId)
    }
    let key = this.keys.get(leaf)
    if (key === undefined) {
      key = make(leaf.tabId, leaf.leafId)
      this.keys.set(leaf, key)
    } else if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      verifyLeafKeyCache(key, make(leaf.tabId, leaf.leafId))
    }
    return key
  }

  /** This sync's records to tie to the leaf each was built or kept from, once its map is final. */
  private pending: [string, RuntimeLeafRecord, RuntimeSyncedLeaf][] = []

  /** O(1) fast path for parked unbound leaves built from the exact same RuntimeSyncedLeaf object. */
  reuseUnchangedUnbound(
    existing: RuntimeLeafRecord | undefined,
    leaf: RuntimeSyncedLeaf
  ): RuntimeLeafRecord | null {
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      !existing ||
      leaf.ptyId !== null ||
      existing.ptyId !== null ||
      existing.connected ||
      existing.writable ||
      existing.leafId !== leaf.leafId ||
      'tailWaitState' in existing ||
      this.builtFrom.get(existing) !== leaf
    ) {
      return null
    }
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      verifyLeafRecordReuse(
        existing,
        buildSyncedLeafRecord({
          leaf,
          existing,
          existingPty: undefined,
          ptyId: null,
          ptyGeneration: existing.ptyGeneration,
          connected: false,
          writable: false,
          graphSyncedAt: 0
        }),
        `${leaf.tabId}::${leaf.leafId}`
      )
    }
    return existing
  }

  /** Fast-path copy for unchanged parked unbound leaves; returns 1 if reused and inserted, 0 if newly deduped, -1 if slow path is needed. */
  tryCopyUnchangedUnbound(
    leafKey: string,
    existing: RuntimeLeafRecord | undefined,
    leaf: RuntimeSyncedLeaf,
    nextLeaves: Map<string, RuntimeLeafRecord>
  ): number {
    const fast = this.reuseUnchangedUnbound(existing, leaf)
    if (fast === null) {
      return -1
    }
    const delta = nextLeaves.has(leafKey) ? 0 : 1
    nextLeaves.set(leafKey, fast)
    return delta
  }

  /** The leaf's record for this sync: kept when a rebuild would match it; with the switch off, always built. */
  record(leafKey: string, input: SyncLeafRecordInput): RuntimeLeafRecord {
    const { existing, ptyId, leaf } = input
    if (
      ptyId === null
        ? existing?.ptyId !== null || existing.leafId !== leaf.leafId
        : existing?.ptyId === null
    ) {
      this.noteProcesslessChange(leafKey)
    }
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return buildSyncedLeafRecord(input)
    }
    const kept = this.reusable(input)
    const record = kept ?? buildSyncedLeafRecord(input)
    if (!(kept && this.builtFrom.get(kept) === input.leaf)) {
      this.pending.push([leafKey, record, input.leaf])
    }
    return record
  }

  /** Ties the installed copy of each record the sync still holds under its key (a duplicate leaf or a
   *  kept detached one can replace it) to the leaf it was built from. */
  settle(
    built: ReadonlyMap<string, RuntimeLeafRecord>,
    installed: ReadonlyMap<string, RuntimeLeafRecord>
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    for (const [leafKey, record, leaf] of this.pending) {
      const copy = built.get(leafKey) === record ? installed.get(leafKey) : undefined
      if (copy) {
        this.builtFrom.set(copy, leaf)
      }
    }
    this.pending = []
  }

  /** `existing` when the sync would rebuild it field for field; null when it must build a new one. */
  private reusable(input: SyncLeafRecordInput): RuntimeLeafRecord | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const { existing, leaf } = input
    if (!existing || !keepsDerivedAndTail(existing, input)) {
      return null
    }
    // Only a pane's wait state is set on a record after install, and a rebuild drops it.
    const kept =
      this.builtFrom.get(existing) === leaf
        ? !('tailWaitState' in existing)
        : sameLeafFields(existing, leaf)
    if (!kept) {
      return null
    }
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      verifyLeafRecordReuse(existing, buildSyncedLeafRecord(input), `${leaf.tabId}::${leaf.leafId}`)
    }
    return existing
  }
}
