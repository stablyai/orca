import {
  abortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import type {
  JournalDomainHistoryFrame,
  JournalDomainHistoryRequest,
  JournalDomainHistoryWork
} from '../history/journal-domain-history-page'
import type { JournalSqlPointRead } from '../journal-sql-point-read'
import type {
  JournalSqlReaderOperation,
  JournalSqlReaderResult
} from '../journal-sql-reader-protocol'

export type ReaderSlotRequestOptions = {
  signal?: AbortSignal
  chat?: string | null
  onPosted?: () => void
}

type QueuedRead = {
  promise: Promise<JournalSqlReaderResult>
  abort: AbortController
  waiters: number
  settled: boolean
  detach: () => void
}

type ReaderDispatch = (
  operation: JournalSqlReaderOperation,
  options: { signal?: AbortSignal; onPosted?: () => void }
) => Promise<JournalSqlReaderResult>

/** Point reads with main-thread side effects or writer backfill loops stay uncoalesced. */
function isCoalescablePointRead(operation: JournalSqlPointRead['operation']): boolean {
  return (
    operation.kind !== 'codex-replies' &&
    operation.kind !== 'conversation-outline' &&
    operation.kind !== 'continuation-transcript' &&
    operation.kind !== 'continuation-spill' &&
    operation.kind !== 'continuation-context'
  )
}

/**
 * Coalesces identical reads while queued before worker dispatch.
 * Detaching right before `postMessage` keeps every waiter linearizable with a WAL snapshot that
 * begins after it arrived.
 */
export class JournalSqlReaderCoalescing {
  private readonly queued = new Map<string, QueuedRead>()

  constructor(
    private readonly dispatch?: ReaderDispatch,
    private readonly assertReadable?: () => void
  ) {}

  requestOperation(
    operation: JournalSqlReaderOperation,
    signal?: AbortSignal
  ): Promise<JournalSqlReaderResult> {
    this.assertReadable?.()
    if (!this.dispatch) {
      throw new Error('journal reader coalescing requires a dispatch function')
    }
    const dispatch = this.dispatch
    if (operation.kind === 'point' && !isCoalescablePointRead(operation.request.operation)) {
      return dispatch(operation, { signal })
    }
    // The first caller labels the shared read. Its name cannot affect the answer.
    const key =
      operation.kind === 'point' && operation.request.operation.kind === 'operation-window'
        ? JSON.stringify(operation, (name, value: unknown) =>
            name === 'caller' ? undefined : value
          )
        : JSON.stringify(operation)
    return this.request(
      key,
      (readSignal, onPosted) => dispatch(operation, { signal: readSignal, onPosted }),
      signal
    )
  }

  async requestDomainHistoryFrame(
    request: JournalDomainHistoryRequest,
    work?: JournalDomainHistoryWork,
    signal?: AbortSignal
  ): Promise<JournalDomainHistoryFrame> {
    const response = await this.requestOperation(
      { kind: 'domain-history', request, ...(work ? { work } : {}) },
      signal
    )
    if (response.type !== 'page') {
      throw new Error('journal reader returned no domain history page')
    }
    return {
      result: response.result,
      ...(response.work ? { work: response.work } : {}),
      ...(response.acceptedUnopened === undefined
        ? {}
        : { acceptedUnopened: response.acceptedUnopened }),
      ...(response.conversationToken === undefined
        ? {}
        : { conversationToken: response.conversationToken })
    }
  }

  async request(
    key: string,
    send: (signal: AbortSignal, onPosted: () => void) => Promise<JournalSqlReaderResult>,
    signal?: AbortSignal
  ): Promise<JournalSqlReaderResult> {
    throwIfSignalAborted(signal)
    let entry = this.queued.get(key)
    if (!entry) {
      const abort = new AbortController()
      let posted = false
      let created: QueuedRead | undefined
      const detach = () => {
        posted = true
        if (created && this.queued.get(key) === created) {
          this.queued.delete(key)
        }
      }
      const promise = send(abort.signal, detach).finally(() => {
        if (created) {
          created.settled = true
        }
        detach()
      })
      // Every waiter may abort before the slot rejects; keep that rejection handled.
      void promise.catch(() => {})
      created = { promise, abort, waiters: 0, settled: false, detach }
      if (!posted) {
        this.queued.set(key, created)
      }
      entry = created
    }
    entry.waiters += 1
    try {
      return await waitForPromiseWithSignal(entry.promise, signal)
    } finally {
      entry.waiters -= 1
      if (entry.waiters === 0 && !entry.settled) {
        entry.detach()
        entry.abort.abort(signal?.aborted ? abortSignalReason(signal) : undefined)
      }
    }
  }

  clear(): void {
    this.queued.clear()
  }
}
