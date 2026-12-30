import {
  parseThreadRecords,
  putThreadRecord,
  type ThreadRecord,
  type ThreadRecords
} from '#shared/threads/thread-record'
import type { RuntimeHost } from '../construction/runtime-host-contract'

/** This host's saved threads: done and closed ones. */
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

  onChanged(listener: () => void): void {
    let last = this.records()
    this.host.store?.onUIChanged?.(() => {
      const next = this.records()
      if (next !== last) {
        last = next
        listener()
      }
    })
  }
}
