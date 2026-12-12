import type { CodexHistoryRecord } from '../../transcript-history/codex/codex-local-history'
import { readRecord } from '../../../codex/app-server/codex-item-field-readers'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import {
  compactionSummary,
  preserveCompactionSummary
} from '../../../../shared/agent-session/conversation-context/agent-session-compaction'

/** Local Codex checkpoints can carry plain text just before the divider. Ignore replacement_history. */
export class CodexCompactionHistory {
  private pending?: { segment: string; content: NonNullable<ReturnType<typeof compactionSummary>> }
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

  attach(row: JournalReplacementItem, previous?: JournalReplacementItem): void {
    const { body } = row
    if (!this.current) {
      if (
        previous &&
        agentJournalItemKey(row.identity) === agentJournalItemKey(previous.identity)
      ) {
        row.body = preserveCompactionSummary(body, previous.body)
      }
      return
    }
    if (body.kind === 'status' && body.presentation === 'compaction') {
      body.compaction = { ...body.compaction, ...this.current }
    } else if (body.kind === 'message' && body.role === 'system') {
      const block = body.blocks[0]
      if (block?.type === 'text' && block.presentation === 'compaction') {
        block.compaction = { ...block.compaction, ...this.current }
      }
    }
  }
}
