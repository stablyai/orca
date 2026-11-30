// A graph sync keeps a pane's record when it would rebuild it field for field, so unchanged panes allocate nothing.

import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import {
  verifyLeafKeyCache,
  verifyLeafRecordReuse
} from '../terminal/surface/graph-sync-cache-oracle'

/** The fields a graph sync derives for a leaf; the rest are the graph leaf's own or carried over. */
export type DerivedLeafFields = Pick<
  RuntimeLeafRecord,
  'ptyId' | 'ptyGeneration' | 'connected' | 'writable'
>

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
  | 'preview'
  | 'waitBlockedAt'
  | 'lastAgentStatus'
  | 'lastAgentStatusObservedLive'
  | 'lastOscTitle'
  | 'lastOscTitleAt'

/** The leaf's terminal tail a sync carries over: the record's own, or its terminal's record. */
export type LeafTailSource = Partial<Pick<RuntimeLeafRecord, CarriedTailField>>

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
  'preview',
  'lastAgentStatusObservedLive'
] as const satisfies readonly CarriedTailField[]

/** A graph leaf's own fields, which a rebuild copies as they are. */
const LEAF_FIELDS = [
  'tabId',
  'worktreeId',
  'leafId',
  'paneRuntimeId',
  'paneTitle',
  'title',
  'parked'
] as const satisfies readonly (keyof RuntimeSyncedLeaf)[]

/** Every field a rebuilt record holds: the leaf's own, the derived ones and the carried tail. */
const RECORD_FIELDS = new Set<string>([
  ...LEAF_FIELDS,
  'ptyId',
  'ptyGeneration',
  'connected',
  'writable',
  'paneTitleUpdatedAt',
  ...NULL_DEFAULT_TAIL_FIELDS,
  ...VALUE_DEFAULT_TAIL_FIELDS
])

/** A new record for the leaf: its own fields, the derived ones, and its terminal's tail. */
export function buildLeafRecord(
  leaf: RuntimeSyncedLeaf,
  derived: DerivedLeafFields,
  existing: RuntimeLeafRecord | undefined,
  tailSource: LeafTailSource | undefined,
  syncedAt: number
): RuntimeLeafRecord {
  return {
    ...leaf,
    ...derived,
    lastOutputAt: tailSource?.lastOutputAt ?? null,
    lastExitCode: tailSource?.lastExitCode ?? null,
    lastExitCause: tailSource?.lastExitCause ?? null,
    tailBuffer: tailSource?.tailBuffer ?? [],
    tailTranscriptBuffer: tailSource?.tailTranscriptBuffer ?? [],
    tailTranscriptChars: tailSource?.tailTranscriptChars ?? 0,
    tailPartialLine: tailSource?.tailPartialLine ?? '',
    tailPendingAnsi: tailSource?.tailPendingAnsi ?? '',
    tailRedrawCursor: tailSource?.tailRedrawCursor ?? null,
    tailTruncated: tailSource?.tailTruncated ?? false,
    tailLinesTotal: tailSource?.tailLinesTotal ?? 0,
    preview: tailSource?.preview ?? '',
    waitBlockedAt: tailSource?.waitBlockedAt ?? null,
    lastAgentStatus: tailSource?.lastAgentStatus ?? null,
    lastAgentStatusObservedLive: tailSource?.lastAgentStatusObservedLive ?? false,
    lastOscTitle: tailSource?.lastOscTitle ?? null,
    lastOscTitleAt: tailSource?.lastOscTitleAt ?? null,
    paneTitleUpdatedAt:
      existing?.ptyId === derived.ptyId && existing.paneTitle === leaf.paneTitle
        ? existing.paneTitleUpdatedAt
        : syncedAt
  }
}

/** Same terminal (so the tail and title stamp carry over from the record itself) and same derived fields. */
function keepsDerivedAndTail(
  existing: RuntimeLeafRecord,
  leaf: RuntimeSyncedLeaf,
  derived: DerivedLeafFields
): boolean {
  if (
    existing.ptyId !== derived.ptyId ||
    existing.ptyGeneration !== derived.ptyGeneration ||
    existing.connected !== derived.connected ||
    existing.writable !== derived.writable ||
    existing.paneTitle !== leaf.paneTitle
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
  for (const key in leaf) {
    if (!RECORD_FIELDS.has(key)) {
      return false
    }
  }
  for (const key in existing) {
    if (!RECORD_FIELDS.has(key)) {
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

  keyOf(leaf: RuntimeSyncedLeaf, make: (tabId: string, leafId: string) => string): string {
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

  /** Whether `record` is known to have been installed from this very leaf object. */
  builtFromLeaf(record: RuntimeLeafRecord, leaf: RuntimeSyncedLeaf): boolean {
    return this.builtFrom.get(record) === leaf
  }

  /** `existing` when the sync would rebuild it field for field; null when it must build a new one. */
  reusable(
    existing: RuntimeLeafRecord | undefined,
    leaf: RuntimeSyncedLeaf,
    derived: DerivedLeafFields,
    tailSource: LeafTailSource | undefined,
    syncedAt: number
  ): RuntimeLeafRecord | null {
    if (!existing || !keepsDerivedAndTail(existing, leaf, derived)) {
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
      verifyLeafRecordReuse(
        existing,
        buildLeafRecord(leaf, derived, existing, tailSource, syncedAt),
        `${leaf.tabId}::${leaf.leafId}`
      )
    }
    return existing
  }

  /** The record installed for a leaf, after the identity source took its copy; only for a
   *  record the sync still holds under its key (a later entry may replace it). */
  installed(record: RuntimeLeafRecord | undefined, leaf: RuntimeSyncedLeaf): void {
    if (record) {
      this.builtFrom.set(record, leaf)
    }
  }
}
