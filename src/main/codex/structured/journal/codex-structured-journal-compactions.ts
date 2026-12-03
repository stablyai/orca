import { createHash } from 'node:crypto'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'
import { MAX_CODEX_GENERIC_TURN_BUCKETS } from './codex-structured-journal-limits'
import { appendCodexLifecycleItem, publishCodexLifecycle } from './codex-structured-journal-sink'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import { agentSessionCompactionRoot } from '../../../../shared/agent-session/journal/agent-journal-status-item-fields'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'

function isCodexCompactionComplete(method: string, params: unknown): boolean {
  return (
    method === 'thread/compacted' ||
    (method === 'item/completed' &&
      readRecord(readRecord(params).item).type === 'contextCompaction')
  )
}

export class CodexJournalCompactions {
  private readonly turns = new Map<string, 'item' | 'legacy'>()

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
    if (previous === 'item' || previous === source) {
      return CODEX_JOURNAL_ADMITTED
    }
    const attribution = this.attributionFor(event.threadId, turnId)
    const admission = appendCodexLifecycleItem(
      this.sink,
      { provider: 'orca', clientMessageId: `codex-compaction:${key}` },
      {
        kind: 'status',
        text: 'Context compacted',
        presentation: 'compaction',
        ...(isRootAgentJournalItem(attribution)
          ? { compactionEvidence: { root: agentSessionCompactionRoot('codex', event.threadId) } }
          : {})
      },
      attribution
    )
    if (!admission.accepted) {
      return admission
    }
    const published = publishCodexLifecycle(this.sink)
    if (!published.accepted) {
      return published
    }
    this.turns.set(key, source)
    while (this.turns.size > MAX_CODEX_GENERIC_TURN_BUCKETS) {
      const oldest = this.turns.keys().next().value
      if (oldest !== undefined) {
        this.turns.delete(oldest)
      }
    }
    return CODEX_JOURNAL_ADMITTED
  }

  clear(): void {
    this.turns.clear()
  }
}

export function codexCompactionKey(threadId: string, turnId: string): string {
  return createHash('sha256')
    .update(JSON.stringify([threadId, turnId]))
    .digest('hex')
}
