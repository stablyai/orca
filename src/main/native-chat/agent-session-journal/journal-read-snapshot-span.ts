import { startSpan } from '../../observability/tracer'

export const JOURNAL_READ_SNAPSHOT_SLOW_MS = 5_000

export type JournalReadSnapshotOwner =
  | 'reader-pool'
  | 'fork-capture'
  | 'ai-vault-discover'
  | 'ai-vault-parse'
  | 'ai-vault-capture'

/** Record a span whenever a journal-DB read snapshot is held over 5 s. */
export function recordLongJournalReadSnapshot(
  owner: JournalReadSnapshotOwner,
  durationMs: number,
  operation?: string
): void {
  if (!Number.isFinite(durationMs) || durationMs < JOURNAL_READ_SNAPSHOT_SLOW_MS) {
    return
  }
  startSpan('agentSession.journal-read-snapshot-slow', {
    attributes: {
      kind: 'agent-session',
      'journal_read.owner': owner,
      'journal_read.duration_ms': Math.round(durationMs),
      ...(operation ? { 'journal_read.operation': operation } : {})
    }
  }).end()
}

export function withSlowSnapshot<T extends object>(
  message: T,
  durationMs: number | undefined
): T & { snapshotMs?: number } {
  return durationMs !== undefined && durationMs >= JOURNAL_READ_SNAPSHOT_SLOW_MS
    ? { ...message, snapshotMs: durationMs }
    : message
}

export class SlowSnapshotTimer {
  private startedAt: number | undefined
  start(enabled: boolean): void {
    this.startedAt = enabled ? performance.now() : undefined
  }
  attach<T extends object>(message: T): T & { snapshotMs?: number } {
    const started = this.startedAt
    this.startedAt = undefined
    return started === undefined ? message : withSlowSnapshot(message, performance.now() - started)
  }
}

export function reportSlowReaderReply(
  reply: { snapshotMs?: number },
  operationKind?: string
): void {
  if (reply.snapshotMs !== undefined) {
    recordLongJournalReadSnapshot('reader-pool', reply.snapshotMs, operationKind)
  }
}
