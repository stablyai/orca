import {
  parseThreadRecords,
  putThreadRecord,
  type ThreadIdentity,
  type ThreadRecord,
  type ThreadRecords
} from '#shared/threads/thread-record'
import { activityMarkRegistryForStore } from '../client/activity-marks/activity-mark-registry'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import {
  isSnoozeOf,
  threadSnoozes,
  threadSnoozeState,
  type ThreadRow,
  type ThreadSnoozeState
} from '../push/notifications/thread-notification-snoozes'

/** This host's saved threads: done and closed ones, and their snoozes. */
export class ThreadRecordStore {
  private saved: unknown
  private parsed: ThreadRecords = {}

  constructor(private readonly host: Pick<RuntimeHost, 'store'>) {}

  /** The same object until a record changes. */
  records(): ThreadRecords {
    const { store } = this.host
    const saved = (store?.getActivityMarkRecords?.() ?? store?.getUI?.())?.threadRecords
    if (saved !== this.saved) {
      this.saved = saved
      this.parsed = parseThreadRecords(saved)
    }
    return this.parsed
  }

  put(record: ThreadRecord): void {
    const now = Date.now()
    const isSnoozed = (old: ThreadRecord) =>
      'until' in (this.snoozeState(old, undefined, now) ?? {})
    this.host.store?.updateUI?.({
      threadRecords: putThreadRecord(this.records(), record, isSnoozed)
    })
  }

  /** The person marked or snoozed it, so it may not go missing with its agent. */
  isChosen(record: ThreadRecord): boolean {
    const { store } = this.host
    const { choice, pane } = record
    return (
      choice?.state === 'done' ||
      choice?.returnedAt !== undefined ||
      (!!store && isSnoozeOf(threadSnoozes(store)?.[pane], record))
    )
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

  snoozeState(thread: ThreadIdentity, row: ThreadRow | undefined, now: number): ThreadSnoozeState {
    const { store } = this.host
    const state = threadSnoozeState(
      store ? threadSnoozes(store)?.[thread.pane] : undefined,
      thread,
      row,
      now
    )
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

  onChanged(listener: () => void): void {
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
