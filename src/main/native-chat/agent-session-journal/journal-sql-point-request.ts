import { setImmediate } from 'node:timers/promises'
import type { JournalInputSingleRead, JournalWaitingCursor } from './journal-input-reads'
import type { JournalOutlineCache } from './journal-domain-outline'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlPointRead } from './journal-sql-point-read'
import type { JournalSqlReaderReply } from './journal-sql-reader-protocol'

export type JournalBackfillPageKind = 'prompt-eligibility-page' | 'waiting-cards-page'

export type BackfillPromptEligibility = (
  sessionId: string,
  signal?: AbortSignal,
  kind?: JournalBackfillPageKind
) => Promise<void>

function waitingBackfillStatus(
  result: Extract<JournalSqlReaderReply, { type: 'point' }>['result']
): { pending: boolean; covered?: JournalWaitingCursor } {
  if (result.kind !== 'input-read') {
    return { pending: false }
  }
  const answers = result.result.kind === 'batch' ? result.result.results : [result.result]
  const item = answers.find(
    (entry) => entry.kind === 'failed-turn-live' && entry.waitingCardsPending
  )
  return item?.kind === 'failed-turn-live'
    ? { pending: true, covered: item.waitingCardsCovered }
    : { pending: false }
}

function withWaitingAfter(
  request: JournalSqlPointRead,
  waitingAfter?: JournalWaitingCursor
): JournalSqlPointRead {
  if (!waitingAfter || request.operation.kind !== 'input-read') {
    return request
  }
  const apply = (op: JournalInputSingleRead): JournalInputSingleRead =>
    op.kind === 'failed-turn-live' && op.ensureWaitingCards ? { ...op, waitingAfter } : op
  const { operation } = request.operation
  return {
    ...request,
    operation: {
      kind: 'input-read',
      operation:
        operation.kind === 'batch'
          ? { kind: 'batch', reads: operation.reads.map(apply) }
          : apply(operation)
    }
  }
}

export async function requestJournalSqlPoint(
  read: (current?: JournalSqlPointRead) => Promise<JournalSqlReaderReply>,
  request: JournalSqlPointRead,
  signal?: AbortSignal,
  cacheOutline?: (cache: JournalOutlineCache) => void,
  backfillPromptEligibility?: BackfillPromptEligibility
) {
  let waitingAfter: JournalWaitingCursor | undefined
  let waitingPages = 0
  for (;;) {
    const response = await read(waitingAfter ? withWaitingAfter(request, waitingAfter) : request)
    if (response.type !== 'point') {
      throw new Error('journal reader returned no point result')
    }
    const { result } = response
    const waiting = waitingBackfillStatus(result)
    if (result.kind === 'continuation-context' && result.context.promptEligibilityPending) {
      if (!backfillPromptEligibility) {
        throw new Error('continuation requires the journal prompt index')
      }
      await backfillPromptEligibility(request.sessionId, signal, 'prompt-eligibility-page')
    } else if (waiting.pending && waitingPages < 1) {
      if (!backfillPromptEligibility) {
        throw new Error('continuation requires the journal waiting-card index')
      }
      waitingPages += 1
      if (waiting.covered) {
        waitingAfter = waiting.covered
      }
      await backfillPromptEligibility(request.sessionId, signal, 'waiting-cards-page')
    } else if (result.kind === 'conversation-outline' && result.cache) {
      const { cache, ...outline } = result
      cacheOutline?.(cache)
      return outline
    } else {
      return result
    }
  }
}

/** Idle-throttled queue of upgraded chats whose waiting-card index needs background completion. */
export class JournalWaitingBackfillPass {
  private readonly pending = new Set<string>()
  constructor(
    private readonly host: {
      writer: Pick<JournalSqlOwner, 'maintain'>
      stopped: AbortController
      requestSweep(): Promise<void>
      pages(op: { kind: 'waiting-cards-page'; sessionId: string }): Promise<boolean>
      report(error: unknown, sessionId?: string): void
    }
  ) {}
  runner(): BackfillPromptEligibility {
    return createJournalBackfillRunner(
      () => this.host.writer,
      this.host.stopped.signal,
      (sessionId) => {
        if (!this.host.stopped.signal.aborted && !this.pending.has(sessionId)) {
          this.pending.add(sessionId)
          void this.host.requestSweep()
        }
      }
    )
  }
  async drain(): Promise<void> {
    for (const sessionId of Array.from(this.pending)) {
      try {
        if (!this.host.stopped.signal.aborted) {
          await this.host
            .pages({ kind: 'waiting-cards-page', sessionId })
            .catch((e) => this.host.report(e, sessionId))
        }
      } finally {
        this.pending.delete(sessionId)
      }
    }
  }
}

export const createJournalBackfillRunner =
  (
    writer: () => Pick<JournalSqlOwner, 'maintain'>,
    stopped: AbortSignal,
    onWaitingMore?: (sessionId: string) => void
  ): BackfillPromptEligibility =>
  (sessionId, caller, kind) =>
    completeJournalPromptEligibility(writer(), sessionId, stopped, caller, kind, onWaitingMore)

/** The waiting handoff yields between writer pages, including on a retry after cancellation. */
export async function completeJournalPromptEligibility(
  writer: Pick<JournalSqlOwner, 'maintain'>,
  sessionId: string,
  stopped: AbortSignal,
  caller?: AbortSignal,
  kind: JournalBackfillPageKind = 'prompt-eligibility-page',
  onWaitingMore?: (sessionId: string) => void
): Promise<void> {
  const signal = caller ? AbortSignal.any([caller, stopped]) : stopped
  for (;;) {
    signal.throwIfAborted()
    const page = await writer.maintain({ kind, sessionId })
    signal.throwIfAborted()
    if (!page || typeof page !== 'object' || !('kind' in page) || page.kind !== kind) {
      throw new Error(`journal writer returned no ${kind} page`)
    }
    if (!page.more) {
      return
    }
    await setImmediate(undefined, { signal })
    // Return after one waiting-cards page so foreground callers stay O(1) and hand any remainder to background maintenance.
    if (kind === 'waiting-cards-page') {
      onWaitingMore?.(sessionId)
      return
    }
  }
}
