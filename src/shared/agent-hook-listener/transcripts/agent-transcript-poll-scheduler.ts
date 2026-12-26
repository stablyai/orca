import { CodexSubagentPollScheduler } from './codex-subagent-poll-scheduler'
import {
  createTranscriptNativeWatcher,
  type TranscriptNativeWatcher
} from './transcript-native-watcher'
import { isWslUncPath } from '../../file-access/wsl-paths'

const ROOT_RECONCILIATION_MS = 5_000

type TranscriptWakeup<T> = {
  key: string
  inFlight: boolean
  value: T
  filePath?: string
  watcher?: TranscriptNativeWatcher
  watcherBound: boolean
  nextBindAt: number
  scheduled: boolean
  delayMs: number
  eventPending: boolean
  initialCheck: boolean
  /** A deadline reached while this key's async poll was reading; it reruns once that poll settles. */
  dueWhileInFlight: boolean
}

/** One deadline timer; root-only sessions use targeted file events with a sparse safety probe. An async poll keeps one read in flight per key and schedules its next tick only after it settles. */
export class AgentTranscriptPollScheduler<T> {
  private readonly entries = new Map<string, TranscriptWakeup<T>>()
  private readonly deadlines: CodexSubagentPollScheduler<TranscriptWakeup<T>>

  constructor(
    private readonly delayMs: number,
    private readonly onDue: (
      key: string,
      value: T,
      owner: { readonly key: string }
    ) => void | Promise<void>
  ) {
    this.deadlines = new CodexSubagentPollScheduler(delayMs, (key, entry) => {
      if (this.entries.get(key) !== entry) {
        return
      }
      entry.scheduled = false
      entry.eventPending = false
      if (entry.inFlight) {
        entry.dueWhileInFlight = true
        return
      }
      entry.initialCheck = false
      let pending: void | Promise<void> = undefined
      try {
        pending = this.onDue(key, entry.value, entry)
      } finally {
        if (pending) {
          entry.inFlight = true
          void pending
            .catch((error: unknown) => {
              console.error('[agent-hooks] transcript poll failed:', error)
            })
            .finally(() => this.settle(entry))
        } else if (this.entries.get(entry.key) === entry && !entry.scheduled) {
          this.clear(entry.key)
        }
      }
    })
  }

  private settle(entry: TranscriptWakeup<T>): void {
    const { key } = entry
    if (this.entries.get(key) !== entry) {
      return
    }
    entry.inFlight = false
    if (entry.dueWhileInFlight) {
      // A wake or newer hook came due mid-read; run again at the normal cadence instead of the sparse probe.
      entry.dueWhileInFlight = false
      entry.scheduled = true
      entry.delayMs = this.delayMs
      this.deadlines.schedule(key, entry, this.delayMs)
      return
    }
    if (!entry.scheduled) {
      this.clear(key)
    }
  }

  /** An explicit `delayMs` shorter than the pending one (a Muse hook ending a quiet back-off) replaces it. */
  schedule(key: string, value: T, filePath?: string, delayMs?: number): void {
    let entry = this.entries.get(key)
    if (entry && entry.filePath !== filePath) {
      this.clear(key)
      entry = undefined
    }
    if (!entry) {
      entry = {
        key,
        inFlight: false,
        value,
        filePath,
        watcherBound: false,
        nextBindAt: 0,
        scheduled: false,
        delayMs: this.delayMs,
        eventPending: false,
        initialCheck: true,
        dueWhileInFlight: false
      }
      this.entries.set(key, entry)
      if (filePath && !isWslUncPath(filePath)) {
        const watchedEntry = entry
        const wake = (): void => {
          if (this.entries.get(watchedEntry.key) !== watchedEntry) {
            return
          }
          if (watchedEntry.watcher?.needsRebind()) {
            watchedEntry.watcherBound = false
            watchedEntry.nextBindAt = 0
          }
          if (watchedEntry.eventPending) {
            return
          }
          watchedEntry.eventPending = true
          watchedEntry.scheduled = true
          watchedEntry.delayMs = this.delayMs
          this.deadlines.schedule(watchedEntry.key, watchedEntry, this.delayMs)
        }
        entry.watcher = createTranscriptNativeWatcher(
          filePath,
          wake,
          () => {
            watchedEntry.watcherBound = false
            watchedEntry.nextBindAt = 0
            wake()
          },
          { watchParent: false }
        )
      }
    }
    entry.value = value
    // The pending callback reads this entry's latest hook, so repeated hooks need neither a new watch nor a new timer.
    if (entry.scheduled && !(delayMs !== undefined && delayMs < entry.delayMs)) {
      return
    }
    const now = performance.now()
    if (entry.watcher?.needsRebind() && now >= entry.nextBindAt) {
      entry.watcherBound = entry.watcher.bind()
      entry.nextBindAt = now + ROOT_RECONCILIATION_MS
    }
    const delay =
      delayMs ?? (entry.watcherBound && !entry.initialCheck ? ROOT_RECONCILIATION_MS : this.delayMs)
    entry.scheduled = true
    entry.delayMs = delay
    this.deadlines.schedule(key, entry, delay)
  }

  move(from: string, to: string): void {
    if (from === to) {
      return
    }
    this.clear(to)
    const entry = this.entries.get(from)
    if (entry) {
      this.entries.delete(from)
      entry.key = to
      this.entries.set(to, entry)
      this.deadlines.move(from, to)
    }
  }

  peek(key: string): T | undefined {
    return this.entries.get(key)?.value
  }

  clear(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) {
      return
    }
    this.entries.delete(key)
    this.deadlines.clear(key)
    entry.watcher?.dispose()
  }

  clearAll(): void {
    this.deadlines.clearAll()
    for (const entry of this.entries.values()) {
      entry.watcher?.dispose()
    }
    this.entries.clear()
  }
}
