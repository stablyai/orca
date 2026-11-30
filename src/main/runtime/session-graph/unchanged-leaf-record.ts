// A graph sync keeps a pane's record when it would rebuild it field for field, so unchanged panes allocate nothing.

import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import { verifyLeafRecordReuse } from '../terminal/surface/graph-sync-cache-oracle'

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

/** Fields a sync carries over from the leaf's terminal tail, with the value it fills in for a missing one. */
const CARRIED_TAIL_DEFAULTS: Readonly<Record<CarriedTailField, unknown>> = {
  lastOutputAt: null,
  lastExitCode: null,
  lastExitCause: null,
  tailBuffer: [],
  tailTranscriptBuffer: [],
  tailTranscriptChars: 0,
  tailPartialLine: '',
  tailPendingAnsi: '',
  tailRedrawCursor: null,
  tailTruncated: false,
  tailLinesTotal: 0,
  preview: '',
  waitBlockedAt: null,
  lastAgentStatus: null,
  lastAgentStatusObservedLive: false,
  lastOscTitle: null,
  lastOscTitleAt: null
}

const DERIVED = new Set(['ptyId', 'ptyGeneration', 'connected', 'writable', 'paneTitleUpdatedAt'])

const rebuiltField = (key: string): boolean => DERIVED.has(key) || key in CARRIED_TAIL_DEFAULTS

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
  for (const key in CARRIED_TAIL_DEFAULTS) {
    const value: unknown = Reflect.get(existing, key)
    // `?? default` would replace a missing or null value the record holds.
    if (
      value === undefined ||
      (value === null && Reflect.get(CARRIED_TAIL_DEFAULTS, key) !== null)
    ) {
      return false
    }
  }
  return true
}

/** The graph leaf's own fields, none more or fewer. */
function sameLeafFields(existing: RuntimeLeafRecord, leaf: RuntimeSyncedLeaf): boolean {
  for (const key in leaf) {
    if (!rebuiltField(key) && !Object.is(Reflect.get(existing, key), Reflect.get(leaf, key))) {
      return false
    }
  }
  for (const key in existing) {
    if (!rebuiltField(key) && !(key in leaf)) {
      return false
    }
  }
  return true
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
    }
    return key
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
    if (this.builtFrom.get(existing) === leaf && !('tailWaitState' in existing)) {
      if (isMainLayoutCacheOracleEnabled()) {
        verifyLeafRecordReuse(
          existing,
          buildLeafRecord(leaf, derived, existing, tailSource, syncedAt),
          `${leaf.tabId}::${leaf.leafId}`
        )
      }
      return existing
    }
    if (!sameLeafFields(existing, leaf)) {
      return null
    }
    this.builtFrom.set(existing, leaf)
    return existing
  }

  /** The record installed for a leaf, after the identity source took its copy. */
  installed(record: RuntimeLeafRecord | undefined, leaf: RuntimeSyncedLeaf): void {
    if (record) {
      this.builtFrom.set(record, leaf)
    }
  }
}
