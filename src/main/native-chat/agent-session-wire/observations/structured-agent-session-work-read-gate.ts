import {
  abortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { JournalObserverResult } from '../../agent-session-journal/status/journal-observer-read'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { JournalSqlWorkResult } from '../../agent-session-journal/current-work/journal-work-read'

type PendingWorkRead = {
  key: string
  result: Promise<JournalSqlWorkResult>
  settled: Promise<void>
  abort: AbortController
  waiters: number
  done: boolean
  finish: () => void
}

type PendingObserverRead = {
  key: string
  result: Promise<JournalObserverResult>
  settled: Promise<void>
}

/** Keeps at most one SQLite observer read active per journal; different-key callers wait before re-capturing. */
export class StructuredAgentSessionObserverReadGate {
  private readonly pending = new WeakMap<SqlAgentSessionJournal, PendingObserverRead>()

  async read(
    journal: SqlAgentSessionJournal,
    key: string,
    start: () => Promise<JournalObserverResult>
  ): Promise<JournalObserverResult | undefined> {
    let entry = this.pending.get(journal)
    if (entry && entry.key !== key) {
      await entry.settled
      return undefined
    }
    if (!entry) {
      const settled = Promise.withResolvers<void>()
      const created: PendingObserverRead = {
        key,
        result: start().finally(() => {
          if (this.pending.get(journal) === created) {
            this.pending.delete(journal)
          }
          settled.resolve()
        }),
        settled: settled.promise
      }
      this.pending.set(journal, created)
      entry = created
    }
    return entry.result
  }
}

/** Keeps at most one SQLite work read active per journal, sharing identical keys and aborting only once every waiter leaves. */
export class StructuredAgentSessionWorkReadGate {
  private readonly pending = new WeakMap<SqlAgentSessionJournal, PendingWorkRead>()

  async read(
    journal: SqlAgentSessionJournal,
    key: string,
    start: (signal: AbortSignal) => Promise<JournalSqlWorkResult>,
    signal?: AbortSignal
  ): Promise<JournalSqlWorkResult | undefined> {
    throwIfSignalAborted(signal)
    let entry = this.pending.get(journal)
    if (entry && entry.key !== key) {
      await waitForPromiseWithSignal(entry.settled, signal)
      return undefined
    }
    if (!entry) {
      const abort = new AbortController()
      const settled = Promise.withResolvers<void>()
      const finish = () => {
        created.done = true
        if (this.pending.get(journal) === created) {
          this.pending.delete(journal)
        }
        settled.resolve()
      }
      const result = start(abort.signal).finally(finish)
      // All waiters may abort before the worker rejects; keep that rejection handled.
      void result.catch(() => {})
      const created: PendingWorkRead = {
        key,
        result,
        settled: settled.promise,
        abort,
        waiters: 0,
        done: false,
        finish
      }
      this.pending.set(journal, created)
      entry = created
    }
    entry.waiters += 1
    try {
      return await waitForPromiseWithSignal(entry.result, signal)
    } finally {
      entry.waiters -= 1
      if (entry.waiters === 0 && !entry.done) {
        entry.finish()
        entry.abort.abort(signal?.aborted ? abortSignalReason(signal) : undefined)
      }
    }
  }
}
