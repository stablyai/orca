// This host's Activity marks (read / clear / manual unread) for every device: devices send per-key changes, the
// host applies them in arrival order, numbers each change and tells subscribers; a device reads what changed
// since the revision it holds. Storage stays the three persisted UI fields, so existing readers are unchanged.
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { randomUUID } from 'node:crypto'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  ACTIVITY_MARK_EVICT_TO,
  ACTIVITY_MARK_FIELDS,
  applyActivityMarkPatch,
  capActivityReadMarks,
  diffActivityMarks,
  isActivityMarkPatchEmpty,
  type ActivityMarkField,
  type ActivityMarkPatch,
  type ActivityMarks
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { AgentActivityMarksResult } from '../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'
import {
  PANE_KEY_TIMESTAMP_MAX_ENTRIES,
  capPaneKeyTimestampRecord
} from '../../../../shared/agent-session/view/pane-key-timestamp-record'

export type MarkStore = Pick<RuntimeStore, 'getWorkspaceSession' | 'getWorkspaceSessionHostIds'> & {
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

function storedRecords(
  ui: Readonly<PersistedUIState>
): Partial<Record<ActivityMarkField, unknown>> {
  return {
    acknowledgedAgentsByPaneKey: ui.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: ui.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: ui.manuallyUnreadTurnsByPaneKey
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
  /** The store's records as last read, so an unchanged store is not diffed again. */
  private seen: Partial<Record<ActivityMarkField, unknown>> = {}
  private readonly listeners = new Set<() => void>()
  /** The panes the window last reported open. */
  private live: ReadonlySet<string> = new Set()

  constructor(private readonly store: MarkStore) {
    const ui = store.getUI()
    this.current = readMarks(ui)
    // Restored read and clear stamps past the host clock are bounded before the first snapshot goes out.
    const now = Date.now()
    const reads = capActivityReadMarks(this.current.acknowledgedAgentsByPaneKey, now)
    const clears = capActivityReadMarks(this.current.activityClearedAtByPaneKey, now)
    if (
      reads !== this.current.acknowledgedAgentsByPaneKey ||
      clears !== this.current.activityClearedAtByPaneKey
    ) {
      this.current = {
        ...this.current,
        acknowledgedAgentsByPaneKey: reads,
        activityClearedAtByPaneKey: clears
      }
      store.updateUI({
        ...(reads !== ui.acknowledgedAgentsByPaneKey
          ? { acknowledgedAgentsByPaneKey: { ...reads } }
          : {}),
        ...(clears !== ui.activityClearedAtByPaneKey
          ? { activityClearedAtByPaneKey: { ...clears } }
          : {})
      })
    }
    // Every writer counts, including whole-record ui.set from older clients and main-side pane remaps.
    this.seen = storedRecords(store.getUI())
    store.onUIChanged?.((ui) => this.refresh(ui))
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The marks as this host holds them now. */
  marks(): ActivityMarks {
    this.refresh(this.store.getUI())
    return this.current
  }

  /**
   * Applies a device's per-key changes; values are capped at this host's clock. `live`: the panes this host's
   * window has open, sent near the cap; eviction never picks one (nor a key just written).
   */
  apply(patch: ActivityMarkPatch, live?: readonly string[]): { epoch: string; revision: number } {
    if (live) {
      this.live = new Set(live)
    }
    // Main's pane remaps write state.ui directly, without a change notice.
    this.refresh(this.store.getUI())
    const { marks, applied } = applyActivityMarkPatch(this.current, patch, Date.now())
    if (!isActivityMarkPatchEmpty(applied)) {
      const updates: Partial<PersistedUIState> = {}
      for (const field of ACTIVITY_MARK_FIELDS) {
        const changes = applied[field]
        if (!changes) {
          continue
        }
        // A last resort: a window sends its closed panes' deletions, so only marks no window clears pile up.
        const capped =
          Object.keys(marks[field]).length > PANE_KEY_TIMESTAMP_MAX_ENTRIES
            ? capPaneKeyTimestampRecord(
                marks[field],
                this.evictionRetain(field, changes),
                undefined,
                ACTIVITY_MARK_EVICT_TO
              )
            : marks[field]
        if (capped !== marks[field]) {
          for (const key of Object.keys(marks[field])) {
            if (!Object.hasOwn(capped, key)) {
              changes[key] = null
            }
          }
          marks[field] = capped
        }
        // The reducer's record is already a fresh copy.
        updates[field] = marks[field]
      }
      this.current = marks
      this.store.updateUI(updates)
      if (!this.store.onUIChanged) {
        // A store without change notifications (headless tests) still reads back what it holds.
        this.refresh(this.store.getUI())
      }
      this.record(applied)
    }
    return { epoch: this.epoch, revision: this.revision }
  }

  readSince(
    epoch: string | undefined,
    sinceRevision: number | undefined
  ): AgentActivityMarksResult {
    this.refresh(this.store.getUI())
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

  private evictionRetain(
    field: ActivityMarkField,
    changes: Readonly<Record<string, unknown>>
  ): Record<string, number> {
    const retain: Record<string, number> = {}
    for (const key of this.live) {
      retain[key] = 1
    }
    for (const key of Object.keys(changes)) {
      retain[key] = 1
    }
    // A restoring window may not have reported its open chats yet.
    if (field === 'acknowledgedAgentsByPaneKey' && this.store.getWorkspaceSession) {
      for (const host of this.store.getWorkspaceSessionHostIds?.() ?? [undefined]) {
        const session = this.store.getWorkspaceSession(host)
        for (const tabs of Object.values(session.unifiedTabs ?? {})) {
          for (const tab of tabs) {
            if (tab.contentType === 'agent-session') {
              retain[chatPaneKey(tab.entityId)] = 1
            }
          }
        }
      }
    }
    return retain
  }

  private refresh(ui: Readonly<PersistedUIState>): void {
    if (ACTIVITY_MARK_FIELDS.every((field) => ui[field] === this.seen[field])) {
      return
    }
    this.seen = storedRecords(ui)
    const next = readMarks(ui)
    const changed = diffActivityMarks(this.current, next)
    this.current = next
    this.record(changed)
  }

  /** Numbers the keys that changed and tells subscribers. */
  private record(changed: ActivityMarkPatch): void {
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
