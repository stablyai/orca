import type { CodexHistoryRecord } from '../../transcript-history/codex/codex-local-history'
import { readRecord } from '../../../codex/app-server/codex-item-field-readers'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { compactionSummary } from '#shared/agent-session/conversation-context/agent-session-compaction'

function compactionTarget({ body }: JournalReplacementItem) {
  if (body.kind === 'status' && body.presentation === 'compaction') {
    return body
  }
  if (body.kind === 'message' && body.role === 'system') {
    const block = body.blocks[0]
    if (block?.type === 'text' && block.presentation === 'compaction') {
      return block
    }
  }
  return undefined
}

type Summary = NonNullable<ReturnType<typeof compactionSummary>>

/** Local Codex checkpoints can carry plain text just before the divider. Ignore replacement_history. */
export class CodexCompactionHistory {
  private pending?: { segment: string; content: Summary }
  private readonly summaries = new Map<string, { content: Summary; bytes: number }>()
  private bytes = 0

  constructor(private readonly maxBytes: number) {}
  private current?: ReturnType<typeof compactionSummary>

  observe({ record, segmentId }: CodexHistoryRecord): void {
    const previous = this.pending
    this.pending = undefined
    this.current = undefined
    if (record?.type === 'compacted') {
      const content = compactionSummary(readRecord(record.payload).message)
      if (content) {
        this.pending = { segment: segmentId, content }
      }
    } else if (previous?.segment === segmentId && record?.type === 'event_msg') {
      const { type, item } = readRecord(record.payload)
      if (
        type === 'context_compacted' ||
        (type === 'item_completed' && readRecord(item).type === 'ContextCompaction')
      ) {
        this.current = previous.content
      }
    }
  }

  remember(row: JournalReplacementItem, previous?: JournalReplacementItem): void {
    if (!compactionTarget(row)) {
      return
    }
    const key = agentJournalItemKey(row.identity)
    const saved = this.summaries.get(key)
    if (saved && !this.current && previous && agentJournalItemKey(previous.identity) === key) {
      return
    }
    if (saved) {
      this.bytes -= saved.bytes
      this.summaries.delete(key)
    }
    if (!this.current) {
      return
    }
    const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(this.current))
    this.summaries.set(key, { content: this.current, bytes })
    this.bytes += bytes
    while (this.bytes > this.maxBytes) {
      const [oldest, entry] = this.summaries.entries().next().value!
      this.summaries.delete(oldest)
      this.bytes -= entry.bytes
    }
  }

  // Optional summaries only spend what remains after retaining the conversation.
  attach(rows: JournalReplacementItem[], remaining: number): JournalReplacementItem[] {
    for (let i = rows.length - 1; i >= 0 && remaining > 0; i--) {
      const row = rows[i]!
      const target = compactionTarget(row)
      if (!target) {
        continue
      }
      const saved = this.summaries.get(agentJournalItemKey(row.identity))
      if (saved) {
        const compaction = { ...target.compaction, ...saved.content }
        const cost =
          Buffer.byteLength(JSON.stringify({ ...target, compaction })) -
          Buffer.byteLength(JSON.stringify(target))
        if (cost <= remaining) {
          target.compaction = compaction
          remaining -= cost
        }
      }
    }
    return rows
  }
}
