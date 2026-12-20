import { basename, extname, isAbsolute } from 'node:path'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../shared/agent-session/journal/agent-session-turn-notice'
import {
  isChatAttachmentStorePath,
  nativeChatAttachmentSpans
} from '../../shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  endedChatTurnOpener,
  endedChatTurnRow
} from '../external-conversations/external-conversation-turn-opener'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { isUntaggedUserMessage, realTurnCompleted } from './bot-turn-rows'

export type ZipHost = Pick<StructuredAgentSessionHost, 'conversation' | 'deps'>
export type ZipJournal = Awaited<ReturnType<ZipHost['conversation']>>['journal']
export type ZipFailureReason = 'failed' | 'too-large' | 'interrupted'

const MAX_CHECKED_KEYS_PER_HOST = 500

function zipFailureNoteId(replyItemId: string): string {
  return `bot-home-zip-failed:${replyItemId}`
}

function zipFailureText(zipPath: string, reason: ZipFailureReason): string {
  const name = basename(zipPath)
  if (reason === 'too-large') {
    return `Could not attach ${name} to this chat because it exceeds the 50 MB limit.`
  }
  if (reason === 'interrupted') {
    return `Could not attach ${name} to this chat because delivery was interrupted before it finished.`
  }
  return `Could not attach ${name} to this chat.`
}

export async function recordBotHomeZipFailure(
  host: ZipHost,
  journal: ZipJournal,
  epoch: string,
  sessionId: string,
  replyItemId: string,
  turnScope: AgentJournalTurnScope,
  zipPath: string,
  reason: ZipFailureReason = 'failed',
  replySequence?: number
): Promise<void> {
  if (journal.cursor().epoch !== epoch) {
    return
  }
  const text = zipFailureText(zipPath, reason)
  const clientMessageId = zipFailureNoteId(replyItemId)
  const existing = await journal.reads.item(
    agentJournalItemKey({ provider: 'orca', clientMessageId })
  )
  // Re-check after awaiting reads so a concurrent /clear or rewind does not inherit a stale notice.
  if (journal.cursor().epoch !== epoch) {
    return
  }
  if (
    existing?.body.kind === 'status' &&
    (reason === 'interrupted' || existing.body.text === text)
  ) {
    return
  }
  await journal.appendItem(
    { provider: 'orca', clientMessageId },
    {
      kind: 'status',
      text,
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    },
    {
      fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      turnScope,
      expectedEpoch: epoch,
      ...(replySequence !== undefined ? { noContextClearAfterSequence: replySequence } : {})
    }
  )
}

export function markBotHomeZipKey(
  store: WeakMap<object, Set<string>>,
  host: object,
  key: string
): void {
  let checked = store.get(host)
  if (!checked) {
    checked = new Set()
    store.set(host, checked)
  }
  if (checked.size >= MAX_CHECKED_KEYS_PER_HOST) {
    checked.clear()
  }
  checked.add(key)
}

export function findEligibleHomeZipReply(rows: TurnEndedRows, turnId: string) {
  const turn = endedChatTurnRow(rows.items, turnId)
  const opener = endedChatTurnOpener(rows, turnId)?.body
  if (
    !turn ||
    opener?.kind !== 'message' ||
    !isUntaggedUserMessage(opener) ||
    opener.connectorDelivery ||
    opener.connectorClaim ||
    !realTurnCompleted(rows, turnId)
  ) {
    return null
  }
  const reply = rows.items.findLast(
    (item) =>
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turn.itemId &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'message' &&
      item.body.role === 'assistant'
  )
  if (!reply?.turnScope || reply.body.kind !== 'message') {
    return { reply: null, zip: null, blockIndex: -1 }
  }
  for (const [index, block] of reply.body.blocks.entries()) {
    if (block.type !== 'text') {
      continue
    }
    const zip = nativeChatAttachmentSpans(
      block.text,
      (path) =>
        isAbsolute(path) &&
        extname(path).toLowerCase() === '.zip' &&
        !isChatAttachmentStorePath(path)
    ).find(
      ({ start, end }) =>
        !block.text.slice(block.text.lastIndexOf('\n', start - 1) + 1, start).trim() &&
        !block.text.slice(end).split('\n', 1)[0]?.trim()
    )
    if (zip) {
      return { reply, zip, blockIndex: index }
    }
  }
  return { reply, zip: null, blockIndex: -1 }
}
