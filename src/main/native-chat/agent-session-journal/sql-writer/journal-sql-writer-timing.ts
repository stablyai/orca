import type { JournalSqlRequest } from './journal-sql-protocol'

export function journalSqlTimingOp(command: JournalSqlRequest['command']): string {
  switch (command.type) {
    case 'write':
      return command.command.operation.kind
    case 'maintenance':
      return `maintenance:${command.operation.kind}`
    case 'effects':
    case 'close':
    case 'promote':
    case 'end-lock-waits':
    case 'stored-output-writes':
    case 'text-tail-writes':
    case 'start-deferred-indexes':
      return command.type
  }
}

/** When each queued request arrived; a rolled-back attempt's run stays run time, not queue wait. */
export class JournalSqlQueueClock {
  private readonly received = new Map<number, { at: number; runMs: number }>()

  receive(id: number): void {
    this.received.set(id, { at: performance.now(), runMs: 0 })
  }

  /** A rolled-back attempt's run stays the request's run time, not queue wait. */
  retried(id: number, runMs: number): void {
    const queued = this.received.get(id)
    if (queued) {
      queued.runMs += runMs
    }
  }

  timing(
    request: Pick<JournalSqlRequest, 'id' | 'urgent' | 'command'>,
    startedAt: number,
    runMs: number
  ) {
    const queued = this.received.get(request.id)
    return {
      op: journalSqlTimingOp(request.command),
      waitMs: startedAt - (queued?.at ?? startedAt) - (queued?.runMs ?? 0),
      runMs: runMs + (queued?.runMs ?? 0)
    }
  }

  forget(id: number): void {
    this.received.delete(id)
  }
}
