import type { ThreadNotificationSnooze } from '#shared/notifications/thread-snooze'
import {
  parseThreadRecords,
  putThreadRecord,
  type ThreadRecord,
  type ThreadRecords
} from '#shared/threads/thread-record'
import { activityMarkRegistryForStore } from '../client/activity-marks/activity-mark-registry'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import { threadSnoozes } from '../push/notifications/thread-notification-snoozes'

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
    this.host.store?.updateUI?.({ threadRecords: putThreadRecord(this.records(), record) })
  }

  snooze(pane: string): ThreadNotificationSnooze | number | undefined {
    return this.host.store ? threadSnoozes(this.host.store)?.[pane] : undefined
  }

  /** Opening or reading a thread that woke is what ends its Woke mark. */
  hasSeenWake(pane: string, wokeAt: number): boolean {
    const marks = activityMarkRegistryForStore(this.host.store)?.marks()
    return (marks?.acknowledgedAgentsByPaneKey[pane] ?? 0) >= wokeAt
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
