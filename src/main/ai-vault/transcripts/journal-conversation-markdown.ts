import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { isKnownHarnessInjectedUserTurnText } from '../../../shared/agent-session/journal/harness-injected-user-turns'
import { nativeChatMessageCopyText } from '../../../shared/native-chat/transcript/messages/native-chat-message-copy-text'
import {
  formatConversationMarkdown,
  type ConversationMarkdownTurn
} from '../../../shared/native-chat/transcript/conversation-markdown'
import { usableJournalHistoryOrigin } from '../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'
import { sameJournalCursor } from '../../native-chat/agent-session-journal/replay/journal-cursor'
import { incompleteConversation } from './conversation-markdown-sink'

export async function journalConversationMarkdown(
  reads: Pick<AgentSessionJournalReads, 'cursor' | 'historyOrigin' | 'visitItems' | 'itemFence'>,
  recover: (items: AgentJournalRenderItem[]) => Promise<string>,
  signal?: AbortSignal,
  forked = false
): Promise<string> {
  const cursor = await reads.cursor()
  const origin = usableJournalHistoryOrigin(await reads.historyOrigin(signal))
  const items: AgentJournalRenderItem[] = []
  await reads.visitItems({ kinds: ['message'], signal }, (_id, _seq, _body, _link, item) => {
    if (isRootAgentJournalItem(item)) {
      items.push(item)
    }
  })
  items.sort((a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))
  // Legacy imports have fence zero. Their first surviving message may be halfway through the file.
  let firstLive = 0
  // A fork can itself inherit a truncated import. Only a native first turn proves this prefix is journal-owned.
  const firstProvider = parseAgentJournalItemKey(items[0]?.itemId ?? '')?.provider
  const nativeFork =
    (origin?.kind === 'native_copy' || (forked && !origin)) &&
    (firstProvider === 'orca' || firstProvider === 'codex')
  while (
    !nativeFork &&
    firstLive < items.length &&
    (await reads.itemFence(items[firstLive]!.itemId)) === 0
  ) {
    firstLive++
  }
  if (origin?.kind === 'legacy_import' && !firstLive) {
    incompleteConversation()
  }
  const prefix = firstLive ? await recover(items.slice(0, firstLive)) : ''
  const turns: ConversationMarkdownTurn[] = []
  for (const { body, shortened } of items.slice(firstLive)) {
    if (body.kind !== 'message' || (body.role !== 'user' && body.role !== 'assistant')) {
      continue
    }
    if (shortened) {
      incompleteConversation()
    }
    const text = nativeChatMessageCopyText(body)
    if (/\n\[Orca: output truncated — \d+ bytes total, digest [0-9a-f]{12}\]/.test(text)) {
      incompleteConversation()
    }
    if (body.role === 'user' && isKnownHarnessInjectedUserTurnText(text)) {
      continue
    }
    turns.push({ role: body.role, text })
  }
  if (!sameJournalCursor(cursor, await reads.cursor())) {
    incompleteConversation()
  }
  return [prefix, formatConversationMarkdown(turns)].filter(Boolean).join('\n\n')
}
