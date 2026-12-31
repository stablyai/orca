import { createHash } from 'node:crypto'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'
import { MAX_CODEX_GENERIC_TURN_BUCKETS } from './codex-structured-journal-limits'
import { appendCodexLifecycleItem, publishCodexLifecycle } from './codex-structured-journal-sink'
import { readCodexErrorInfo, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import { agentSessionCompactionRow } from '#shared/agent-session/conversation-context/agent-session-compaction'

function isCodexCompactionComplete(method: string, params: unknown): boolean {
  return (
    method === 'thread/compacted' ||
    (method === 'item/completed' &&
      readRecord(readRecord(params).item).type === 'contextCompaction')
  )
}

/** A usage report's context size (the last request's total, as context usage reads it) and spend so far. */
function codexUsage(params: unknown): { used: number; spent: unknown } | undefined {
  const usage = readRecord(readRecord(params).tokenUsage)
  const used = readRecord(usage.last).totalTokens
  return typeof used === 'number' && Number.isFinite(used) && used > 0
    ? { used, spent: readRecord(usage.total).totalTokens }
    : undefined
}

function isCodexCompactionStart(method: string, params: unknown): boolean {
  return (
    method === 'item/started' && readRecord(readRecord(params).item).type === 'contextCompaction'
  )
}

export class CodexJournalCompactions {
  private readonly turns = new Map<
    string,
    { source: 'item' | 'legacy'; sizes?: { before?: number; after?: number } }
  >()
  /** Per thread: the usage Codex last reported. */
  private readonly usage = new Map<string, { used: number; spent: unknown }>()
  /** Per thread, while compacting: the size it started from and the size after. Before completing
   *  the item Codex restates the new size in a report that spends nothing. */
  private readonly running = new Map<string, { before?: number; after?: number }>()

  constructor(
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly activeTurn: (threadId: string) => string | null,
    private readonly attributionFor: CodexRowAttribution,
    /** Records compaction evidence for the command carried by this turn. */
    private readonly compacted: (threadId: string, turnId: string) => void
  ) {}

  handle(event: {
    threadId: string
    method: string
    params: unknown
  }): CodexJournalTranslationAdmission | null {
    if (isCodexCompactionStart(event.method, event.params)) {
      this.running.set(event.threadId, { before: this.usage.get(event.threadId)?.used })
      return null
    }
    if (!isCodexCompactionComplete(event.method, event.params)) {
      return null
    }
    const turnId = readCodexTurnId(event.params) ?? this.activeTurn(event.threadId)
    if (!turnId) {
      return null
    }
    this.compacted(event.threadId, turnId)
    // Collapse compactions within a thread/turn; the canonical item replaces its legacy fallback.
    const key = codexCompactionKey(event.threadId, turnId)
    const source = event.method === 'item/completed' ? 'item' : 'legacy'
    const previous = this.turns.get(key)
    if (previous?.source === 'item' || previous?.source === source) {
      this.running.delete(event.threadId)
      return CODEX_JOURNAL_ADMITTED
    }
    // The canonical item replacing its legacy fallback keeps the sizes measured for it.
    const sizes = this.running.get(event.threadId) ?? previous?.sizes
    const params = readRecord(event.params)
    const summary = source === 'item' ? readRecord(params.item).summary : params.summary
    const admission = appendCodexLifecycleItem(
      this.sink,
      { provider: 'orca', clientMessageId: `codex-compaction:${key}` },
      agentSessionCompactionRow(sizes?.before, sizes?.after, summary, {
        provider: 'Codex',
        measurement: 'usage'
      }),
      this.attributionFor(event.threadId, turnId)
    )
    if (!admission.accepted) {
      return admission
    }
    const published = publishCodexLifecycle(this.sink)
    if (!published.accepted) {
      return published
    }
    this.turns.set(key, { source, sizes })
    this.running.delete(event.threadId)
    while (this.turns.size > MAX_CODEX_GENERIC_TURN_BUCKETS) {
      const oldest = this.turns.keys().next().value
      if (oldest !== undefined) {
        this.turns.delete(oldest)
      }
    }
    return CODEX_JOURNAL_ADMITTED
  }

  /** Any other end (a good turn, a Stop, another failure) means the thread can still go on. */
  turnEnded(threadId: string, params: unknown): void {
    const { error } = readRecord(readRecord(params).turn)
    if (readCodexErrorInfo({ error })?.error !== 'contextWindowExceeded') {
      this.running.delete(threadId)
    }
  }

  /** Codex began compacting this thread and never completed it. */
  readonly unfinished = (threadId: string): boolean => this.running.has(threadId)

  observeUsage(threadId: string, params: unknown): void {
    const usage = codexUsage(params)
    if (!usage) {
      return
    }
    const previous = this.usage.get(threadId)
    const sizes = this.running.get(threadId)
    if (sizes) {
      // The newest report wins unless it is the summarization request's own, which spends tokens.
      sizes.after = previous && previous.spent !== usage.spent ? undefined : usage.used
    }
    this.usage.set(threadId, usage)
  }

  clear(): void {
    this.turns.clear()
    this.usage.clear()
    this.running.clear()
  }
}

export function codexCompactionKey(threadId: string, turnId: string): string {
  return createHash('sha256')
    .update(JSON.stringify([threadId, turnId]))
    .digest('hex')
}
