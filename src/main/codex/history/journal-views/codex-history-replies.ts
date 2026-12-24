import { retainedSize } from './codex-history-workspace'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/chat-reads/journal-sql-reads-types'
import { codexMessageBlocks } from '../../structured/items/codex-structured-item-translation'
import type { CodexRepliesRead } from '../../../native-chat/agent-session-journal/provider-history/journal-domain-codex-replies'
import { CODEX_RESTORE_MAX_BYTES } from '../../structured/journal/codex-structured-journal-translation-restore'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'

export async function matchCodexHelperReplies(
  {
    threadId,
    turnId,
    reads,
    live,
    active = live,
    signal,
    check
  }: {
    threadId: string
    turnId: string
    reads: Pick<JournalSqlReads, 'codexReplies'>
    live?: true
    active?: boolean
    signal?: AbortSignal
    check: () => void
  },
  messages: ReadonlyMap<number, CodexThreadItem>,
  ordinal: number,
  last: number
) {
  const replies: CodexRepliesRead['replies'] = []
  const types = new Map<number, string>()
  let bytes = 0
  for (const [index, message] of messages) {
    check()
    types.set(index, message.type)
    if (message.type !== 'agentMessage') {
      continue
    }
    const blocks = codexMessageBlocks(message)
    const block = blocks[0]
    const text = block?.type === 'text' ? block.text : ''
    const details =
      message.delivery === 'async' && Array.isArray(message.questions)
        ? { questions: message.questions }
        : block?.type === 'image-ref'
          ? blocks
          : undefined
    if (text || details) {
      bytes += Buffer.byteLength(text) + (details ? retainedSize(details, null) : 0)
      if (bytes > CODEX_RESTORE_MAX_BYTES) {
        throw new Error('history-workspace-too-large')
      }
      replies.push({ index, text, details })
    }
  }
  check()
  if (!replies.length) {
    return { replies: [], next: last + 1 }
  }
  const order = await reads.codexReplies(
    { threadId, turnId, live, active, messages: types, replies, ordinal, last },
    signal
  )
  check()
  return order
}
