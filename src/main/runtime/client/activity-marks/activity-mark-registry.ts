// This host's Activity marks (read / clear / manual unread) for every device: devices send per-key changes, the
// host applies them in arrival order, numbers each change and tells subscribers; a device reads what changed
// since the revision it holds. Storage stays the three persisted UI fields, so existing readers are unchanged.
import { randomUUID } from 'node:crypto'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  ACTIVITY_MARK_FIELDS,
  applyActivityMarkPatch,
  diffActivityMarks,
  isActivityMarkPatchEmpty,
  type ActivityMarkField,
  type ActivityMarkPatch,
  type ActivityMarks
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { AgentActivityMarksResult } from '../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'

type MarkStore = {
  getUI: () => PersistedUIState
  updateUI: (updates: Partial<PersistedUIState>) => void
  onUIChanged?: (listener: (ui: Readonly<PersistedUIState>) => void) => () => void
}

// Revisions of deleted marks are what grows; past this many, readers behind are sent a full reset instead.
const MAX_TRACKED_KEYS = 6000

const EMPTY: Readonly<Record<string, number>> = Object.freeze({})

function readMarks(ui: Readonly<PersistedUIState>): ActivityMarks {
  return {
    acknowledgedAgentsByPaneKey: ui.acknowledgedAgentsByPaneKey ?? EMPTY,
    activityClearedAtByPaneKey: ui.activityClearedAtByPaneKey ?? EMPTY,
    manuallyUnreadTurnsByPaneKey: ui.manuallyUnreadTurnsByPaneKey ?? EMPTY
  }
}

const trackedKey = (field: ActivityMarkField, key: string): string => `${field}\u0000${key}`

export class ActivityMarkRegistry {
  readonly epoch = randomUUID()
  private revision = 0
  /** Readers at or below this revision may have missed a dropped deletion; they get a reset. */
  private floor = 0
  private readonly revisionByKey = new Map<string, number>()
  private current: ActivityMarks
  private readonly listeners = new Set<() => void>()

  constructor(private readonly store: MarkStore) {
    this.current = readMarks(store.getUI())
    // Every writer counts, including whole-record ui.set from older clients and main-side pane remaps.
    store.onUIChanged?.((ui) => this.observe(readMarks(ui)))
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The marks as this host holds them now. */
  marks(): ActivityMarks {
    return this.current
  }

  /** Applies a device's per-key changes; values are capped at this host's clock. */
  apply(patch: ActivityMarkPatch): { epoch: string; revision: number } {
    const { marks, applied } = applyActivityMarkPatch(this.current, patch, Date.now())
    if (!isActivityMarkPatchEmpty(applied)) {
      const updates: Partial<PersistedUIState> = {}
      for (const field of ACTIVITY_MARK_FIELDS) {
        if (applied[field]) {
          updates[field] = { ...marks[field] }
        }
      }
      this.store.updateUI(updates)
      // A store without change notifications (headless tests) still records the write.
      this.observe(readMarks(this.store.getUI()))
    }
    return { epoch: this.epoch, revision: this.revision }
  }

  readSince(
    epoch: string | undefined,
    sinceRevision: number | undefined
  ): AgentActivityMarksResult {
    const base = { epoch: this.epoch, revision: this.revision }
    const incremental =
      epoch === this.epoch &&
      sinceRevision !== undefined &&
      sinceRevision >= this.floor &&
      sinceRevision <= this.revision
    if (incremental && sinceRevision === this.revision) {
      return { ...base, unchanged: true }
    }
    if (!incremental) {
      return { ...base, reset: true, marks: snapshot(this.current) }
    }
    const marks: ActivityMarkPatch = {}
    for (const [id, revision] of this.revisionByKey) {
      if (revision <= sinceRevision) {
        continue
      }
      const split = id.indexOf('\u0000')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ids are built by trackedKey from an ActivityMarkField.
      const field = id.slice(0, split) as ActivityMarkField
      const key = id.slice(split + 1)
      ;(marks[field] ??= {})[key] = this.current[field][key] ?? null
    }
    return { ...base, reset: false, marks }
  }

  private observe(next: ActivityMarks): void {
    const changed = diffActivityMarks(this.current, next)
    this.current = next
    if (isActivityMarkPatchEmpty(changed)) {
      return
    }
    this.revision += 1
    for (const field of ACTIVITY_MARK_FIELDS) {
      for (const key of Object.keys(changed[field] ?? {})) {
        const id = trackedKey(field, key)
        this.revisionByKey.delete(id)
        this.revisionByKey.set(id, this.revision)
      }
    }
    this.pruneDeletedKeys()
    this.listeners.forEach((listener) => listener())
  }

  private pruneDeletedKeys(): void {
    if (this.revisionByKey.size <= MAX_TRACKED_KEYS) {
      return
    }
    for (const [id, revision] of this.revisionByKey) {
      const split = id.indexOf('\u0000')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ids are built by trackedKey from an ActivityMarkField.
      const field = id.slice(0, split) as ActivityMarkField
      if (this.current[field][id.slice(split + 1)] === undefined) {
        this.revisionByKey.delete(id)
        this.floor = Math.max(this.floor, revision)
      }
    }
  }
}

function snapshot(marks: ActivityMarks): ActivityMarkPatch {
  return {
    acknowledgedAgentsByPaneKey: { ...marks.acknowledgedAgentsByPaneKey },
    activityClearedAtByPaneKey: { ...marks.activityClearedAtByPaneKey },
    manuallyUnreadTurnsByPaneKey: { ...marks.manuallyUnreadTurnsByPaneKey }
  }
}

const registries = new WeakMap<object, ActivityMarkRegistry>()

/** One registry per profile store, shared by the desktop window's IPC and paired devices' RPC. */
export function activityMarkRegistryFor(store: MarkStore): ActivityMarkRegistry {
  let registry = registries.get(store)
  if (!registry) {
    registry = new ActivityMarkRegistry(store)
    registries.set(store, registry)
  }
  return registry
}

/** The registry over a runtime's store, or null for a store without UI state (headless tests). */
export function activityMarkRegistryForStore(
  store: Partial<MarkStore> | null | undefined
): ActivityMarkRegistry | null {
  if (!store?.getUI || !store.updateUI) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getUI and updateUI were checked present just above.
  return activityMarkRegistryFor(store as MarkStore)
}

/** Tells paired devices that marks moved, so each reads what changed since its revision. */
export function publishActivityMarkChanges(
  store: Partial<MarkStore> | null | undefined,
  emit: (event: { type: 'activityMarksChanged' }) => void
): void {
  activityMarkRegistryForStore(store)?.subscribe(() => emit({ type: 'activityMarksChanged' }))
}
