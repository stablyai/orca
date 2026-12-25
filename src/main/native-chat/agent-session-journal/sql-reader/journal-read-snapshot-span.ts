import { startSpan } from '../../../observability/tracer'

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

export function timedSqliteStatement<T>(
  onSnapshot: ((durationMs: number) => void) | undefined,
  fn: () => T
): T {
  const startedAt = performance.now()
  try {
    return fn()
  } finally {
    onSnapshot?.(performance.now() - startedAt)
  }
}

export class SlowSnapshotTimer {
  private opStartedAt: number | undefined
  private forkStartedAt: number | undefined

  start(operation: { kind: string; sessionId?: string }): void {
    const { kind } = operation
    if (kind === 'fork-prepare') {
      this.opStartedAt = undefined
      this.forkStartedAt = performance.now()
    } else if (
      kind.startsWith('fork-') ||
      kind === 'conversion-release' ||
      (kind === 'conversion-storage' && !operation.sessionId)
    ) {
      this.opStartedAt = undefined
    } else {
      this.opStartedAt = performance.now()
    }
  }

  attach<T extends { type: string; result?: unknown }>(
    message: T
  ): T & { snapshotMs?: number; snapshotOwner?: 'fork-capture' } {
    if (this.opStartedAt !== undefined) {
      const durationMs = performance.now() - this.opStartedAt
      this.opStartedAt = undefined
      return durationMs >= JOURNAL_READ_SNAPSHOT_SLOW_MS
        ? { ...message, snapshotMs: durationMs }
        : message
    }
    if (this.forkStartedAt !== undefined && this.endsForkSnapshot(message)) {
      const durationMs = performance.now() - this.forkStartedAt
      this.forkStartedAt = undefined
      return durationMs >= JOURNAL_READ_SNAPSHOT_SLOW_MS
        ? { ...message, snapshotMs: durationMs, snapshotOwner: 'fork-capture' }
        : message
    }
    return message
  }

  private endsForkSnapshot(message: { type: string; result?: unknown }): boolean {
    if (message.type === 'failed' || message.type === 'released') {
      return true
    }
    if (message.type === 'fork-next' && typeof message.result === 'object' && message.result) {
      return (
        'kind' in message.result &&
        message.result.kind === 'progress' &&
        'sourceReleased' in message.result &&
        message.result.sourceReleased === true
      )
    }
    return false
  }
}

export function reportSlowReaderReply(
  reply: { snapshotMs?: number; snapshotOwner?: 'fork-capture' },
  operationKind?: string
): void {
  if (reply.snapshotMs !== undefined) {
    const owner: JournalReadSnapshotOwner =
      reply.snapshotOwner === 'fork-capture' || operationKind?.startsWith('fork-')
        ? 'fork-capture'
        : 'reader-pool'
    recordLongJournalReadSnapshot(owner, reply.snapshotMs, operationKind)
  }
}
