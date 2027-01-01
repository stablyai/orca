import type { ThreadNotificationSnooze } from '#shared/notifications/thread-snooze'
import { threadDoneAfterMs } from '#shared/threads/thread-inactivity'
import {
  findThreadRecord,
  parseThreadRecords,
  putThreadRecord,
  threadKey,
  type ThreadIdentity,
  type ThreadRecord,
  type ThreadRecords
} from '#shared/threads/thread-record'
import { activityMarkRegistryForStore } from '../client/activity-marks/activity-mark-registry'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import {
  isSnoozeOf,
  markThreadsSeen,
  threadSnoozes,
  threadSnoozeState,
  writeThreadSnooze,
  type NewSnooze,
  type ThreadRow,
  type ThreadSnoozeState
} from '../push/notifications/thread-notification-snoozes'

/** This host's saved threads: done and closed ones, and their snoozes. */
export class ThreadRecordStore {
  private saved: unknown
  private parsed: ThreadRecords = {}

  constructor(private readonly host: Pick<RuntimeHost, 'store' | 'requireStore'>) {}

  /** While several are saved at once. */
  private draft?: { records: ThreadRecords; floor: number }

  /** Saves everything `run` puts in one write. */
  batch(run: () => void): void {
    const before = { records: this.records(), floor: this.floor() }
    this.draft = before
    try {
      run()
    } finally {
      const { records, floor } = this.draft
      this.draft = undefined
      if (records !== before.records) {
        this.save(records, floor)
      }
    }
  }

  /** The same object until a record changes. */
  records(): ThreadRecords {
    if (this.draft) {
      return this.draft.records
    }
    const { store } = this.host
    const saved = (store?.getActivityMarkRecords?.() ?? store?.getUI?.())?.threadRecords
    if (saved !== this.saved) {
      this.saved = saved
      this.parsed = parseThreadRecords(saved)
    }
    return this.parsed
  }

  doneAfterMs(): number {
    return threadDoneAfterMs(this.host.store?.getSettings())
  }

  put(record: ThreadRecord): void {
    const now = Date.now()
    const isSnoozed = (old: ThreadRecord) =>
      'until' in (this.snoozeState(old, undefined, now) ?? {})
    const prior = findThreadRecord(this.records(), record)
    const reopenedAt = Math.max(record.reopenedAt ?? 0, prior?.reopenedAt ?? 0)
    const kept = reopenedAt ? { ...record, reopenedAt } : record
    const { records, floor = 0 } = putThreadRecord(this.records(), kept, isSnoozed)
    const next = Math.max(floor, this.floor())
    if (this.draft) {
      this.draft = { records, floor: next }
    } else {
      this.save(records, next)
    }
  }

  private save(threadRecords: ThreadRecords, floor: number): void {
    this.host.store?.updateUI?.({
      threadRecords,
      ...(floor > this.floor() ? { threadRecordsFloor: floor } : {})
    })
  }

  /** A thread no newer than this may have been dropped, or deleted, to make room. */
  floor(): number {
    if (this.draft) {
      return this.draft.floor
    }
    const { store } = this.host
    const saved = (store?.getActivityMarkRecords?.() ?? store?.getUI?.())?.threadRecordsFloor
    return typeof saved === 'number' && Number.isFinite(saved) ? saved : 0
  }

  hasLook(thread: ThreadIdentity): boolean {
    return findThreadRecord(this.records(), thread)?.last !== undefined
  }

  /** The person marked or snoozed it, so it may not go missing with its agent. */
  isChosen(record: ThreadRecord): boolean {
    const { choice } = record
    return (
      choice?.state === 'done' ||
      choice?.returnedAt !== undefined ||
      this.savedSnooze(record) !== undefined
    )
  }

  /**
   * The thread's newest snooze and where it is saved: under its pane, which is what mutes its alerts, under the
   * pane it closed in, or under its own key once another session runs there.
   */
  savedSnooze(thread: ThreadIdentity): { key: string; row: ThreadNotificationSnooze } | undefined {
    const { store } = this.host
    const rows = store ? threadSnoozes(store) : undefined
    if (!rows) {
      return undefined
    }
    const closedIn = findThreadRecord(this.records(), thread)?.pane
    let newest: { key: string; row: ThreadNotificationSnooze } | undefined
    for (const key of new Set([threadKey(thread), thread.pane, closedIn])) {
      const row = key === undefined ? undefined : rows[key]
      if (
        key !== undefined &&
        isSnoozeOf(row, thread) &&
        (key !== closedIn || key === thread.pane || row.provider === thread.provider) &&
        row.revision > (newest?.row.revision ?? 0)
      ) {
        newest = { key, row }
      }
    }
    return newest
  }

  hasSnooze(pane: string): boolean {
    return !!this.host.store && threadSnoozes(this.host.store)?.[pane] !== undefined
  }

  hasSnoozes(): boolean {
    const { store } = this.host
    const now = Date.now()
    return Object.values((store && threadSnoozes(store)) ?? {}).some(
      (row) => typeof row === 'object' && !('cleared' in row) && row.until > now
    )
  }

  /** Under the pane while the thread is open there, else under its own key. */
  /** `setAt`: when a desktop chose it, if not now. */
  saveSnooze(thread: ThreadIdentity, isOpen: boolean, snooze: NewSnooze, setAt?: number): void {
    const store = this.host.requireStore()
    const key = thread.chat || isOpen ? thread.pane : threadKey(thread)
    const saved = this.savedSnooze(thread)
    this.keepOther(key, thread)
    writeThreadSnooze(store, key, snooze, saved?.row.revision, setAt)
    if (saved && saved.key !== key && !('cleared' in saved.row)) {
      // What it replaces must not go on muting the pane it was saved under.
      const { until, revision, setAt, agent, provider } = saved.row
      const ended = { cleared: true as const, until, revision, setAt, agent, provider }
      const rows = { ...threadSnoozes(store), [saved.key]: ended }
      store.updateUI?.({ threadNotificationSnoozes: rows })
    }
  }

  private otherSnooze(
    saved: ThreadNotificationSnooze | number | undefined,
    thread: ThreadIdentity
  ): ThreadNotificationSnooze | undefined {
    return typeof saved === 'object' && !isSnoozeOf(saved, thread) ? saved : undefined
  }

  /** Under the same revision, so the desktop that set it can still wake it. */
  moveSnooze(from: string, to: string, thread: ThreadIdentity): void {
    this.keepOther(to, thread)
    const store = this.host.requireStore()
    const rows = { ...threadSnoozes(store) }
    const snooze = rows[from]
    if (snooze === undefined) {
      return
    }
    // Left behind, it would outlive the end of the one that moved.
    delete rows[from]
    rows[to] = snooze
    store.updateUI?.({ threadNotificationSnoozes: rows })
  }

  /**
   * The session before this one in a pane keeps its own snooze, or its Woke mark that this one's reads would end.
   * `endedOnly`: a snooze that still runs stays, for its last alert and for the desktop that may wake it there.
   */
  keepOther(pane: string, thread: ThreadIdentity, endedOnly = false): void {
    const { store } = this.host
    const rows = store ? threadSnoozes(store) : undefined
    const other = this.otherSnooze(rows?.[pane], thread)
    if (!store || !other) {
      return
    }
    const ended = 'cleared' in other || other.until <= Date.now()
    const isOver = other.seen || ('cleared' in other && other.returnedAt === undefined)
    const { agent, provider, revision } = other
    const key = threadKey({ ...thread, agent: agent ?? thread.agent, provider })
    const own = rows?.[key]
    if ((ended ? isOver : endedOnly) || (typeof own === 'object' && own.revision > revision)) {
      return
    }
    if (ended) {
      // The same end under its own key: an undo of what ended it still holds.
      const copied = { ...rows, [key]: other, [pane]: { ...other, seen: true as const } }
      store.updateUI?.({ threadNotificationSnoozes: copied })
    } else {
      writeThreadSnooze(store, key, other)
    }
  }

  snoozeState(thread: ThreadIdentity, row: ThreadRow | undefined, now: number): ThreadSnoozeState {
    const { store } = this.host
    const state = threadSnoozeState(this.savedSnooze(thread)?.row, thread, row, now)
    if (!state || 'until' in state || state.seen) {
      return state
    }
    const marks = activityMarkRegistryForStore(store)?.marks()
    if (!row && !thread.chat) {
      // Its pane may run another session now, whose reads are not this thread's.
      return state
    }
    const readAt = marks?.acknowledgedAgentsByPaneKey[thread.pane] ?? 0
    return readAt >= state.returnedAt ? { ...state, seen: true } : state
  }

  /** Saves that the person saw it come back, which its row will not say for long. */
  saveSeen(thread: ThreadIdentity, row: ThreadRow | undefined): void {
    const saved = this.savedSnooze(thread)
    if (saved && !saved.row.seen) {
      const state = this.snoozeState(thread, row, Date.now())
      if (state && 'returnedAt' in state && state.seen) {
        markThreadsSeen(this.host.requireStore(), [saved.key])
      }
    }
  }

  onChanged(listener: () => void): void {
    const marks = activityMarkRegistryForStore(this.host.store)
    marks?.subscribe((paneKeys) => {
      markThreadsSeen(this.host.requireStore(), paneKeys, marks.marks().acknowledgedAgentsByPaneKey)
    })
    const read = () => {
      const { store } = this.host
      return [this.records(), store && threadSnoozes(store)]
    }
    let last = read()
    this.host.store?.onUIChanged?.(() => {
      const next = read()
      if (next.some((value, index) => value !== last[index])) {
        last = next
        listener()
      }
    })
  }
}
