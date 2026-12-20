import { basename, extname, isAbsolute } from 'node:path'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../shared/agent-session/journal/agent-session-turn-notice'
import {
  isChatAttachmentStorePath,
  isChatZipAttachmentPath,
  nativeChatAttachmentPaths,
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
const ZIP_PENDING_PREFIX = 'bot-home-zip-pending:'

function zipPendingNoteId(replyItemId: string): string {
  return `${ZIP_PENDING_PREFIX}${replyItemId}`
}

function zipFailureNoteId(replyItemId: string): string {
  return `bot-home-zip-failed:${replyItemId}`
}

export function parseZipPendingItemId(itemId: string): string | null {
  const identity = parseAgentJournalItemKey(itemId)
  if (identity?.provider !== 'orca' || !identity.clientMessageId.startsWith(ZIP_PENDING_PREFIX)) {
    return null
  }
  const replyItemId = identity.clientMessageId.slice(ZIP_PENDING_PREFIX.length)
  return replyItemId || null
}

export function hasStoredChatZipAttachment(
  item: AgentJournalRenderItem | null | undefined
): boolean {
  return (
    item?.body.kind === 'message' &&
    item.body.blocks.some(
      (entry) =>
        entry.type === 'text' && nativeChatAttachmentPaths(entry.text).some(isChatZipAttachmentPath)
    )
  )
}

export async function readBotHomeZipFailure(
  journal: ZipJournal,
  replyItemId: string
): Promise<AgentJournalRenderItem | null> {
  return journal.reads.item(
    agentJournalItemKey({ provider: 'orca', clientMessageId: zipFailureNoteId(replyItemId) })
  )
}

export async function recordBotHomeZipPending(
  host: ZipHost,
  journal: ZipJournal,
  epoch: string,
  sessionId: string,
  replyItemId: string,
  turnScope: AgentJournalTurnScope,
  zipPath: string,
  replySequence: number
): Promise<boolean> {
  if (journal.cursor().epoch !== epoch) {
    return false
  }
  const clientMessageId = zipPendingNoteId(replyItemId)
  const existing = await journal.reads.item(
    agentJournalItemKey({ provider: 'orca', clientMessageId })
  )
  if (journal.cursor().epoch !== epoch) {
    return false
  }
  if (existing) {
    return true
  }
  const appended = await journal.appendItem(
    { provider: 'orca', clientMessageId },
    {
      kind: 'status',
      text: `Attaching ${basename(zipPath)} to this chat…`,
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    },
    {
      fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      turnScope,
      expectedEpoch: epoch,
      noContextClearAfterSequence: replySequence
    }
  )
  return Boolean(appended)
}

export async function clearBotHomeZipPending(
  host: ZipHost,
  journal: ZipJournal,
  sessionId: string,
  replyItemId: string,
  pendingItemId?: string
): Promise<void> {
  const clientMessageId = zipPendingNoteId(replyItemId)
  const key = pendingItemId ?? agentJournalItemKey({ provider: 'orca', clientMessageId })
  const existing = await journal.reads.item(key)
  if (!existing) {
    return
  }
  const identity = parseAgentJournalItemKey(key) ?? { provider: 'orca' as const, clientMessageId }
  await journal.appendTombstone(identity, {
    fence: structuredAgentSessionConversationFence(host.deps.store, sessionId)
  })
}

export function clearBotHomeZipPendingSafely(
  host: ZipHost,
  journal: ZipJournal,
  sessionId: string,
  replyItemId: string,
  pendingItemId?: string,
  label = 'pending Home Chat ZIP note'
): Promise<boolean> {
  return clearBotHomeZipPending(host, journal, sessionId, replyItemId, pendingItemId).then(
    () => true,
    (error: unknown) => {
      console.warn(`[bots] could not clear ${label}`, error)
      return false
    }
  )
}

export async function clearBotHomeZipNotices(
  host: ZipHost,
  journal: ZipJournal,
  sessionId: string,
  replyItemId: string,
  pendingItemId?: string
): Promise<boolean> {
  let ok = true
  try {
    await clearBotHomeZipPending(host, journal, sessionId, replyItemId, pendingItemId)
  } catch (error) {
    ok = false
    console.warn('[bots] could not clear pending Home Chat ZIP note', error)
  }
  try {
    const existingFailure = await readBotHomeZipFailure(journal, replyItemId)
    if (existingFailure) {
      await journal.appendTombstone(
        { provider: 'orca', clientMessageId: zipFailureNoteId(replyItemId) },
        { fence: structuredAgentSessionConversationFence(host.deps.store, sessionId) }
      )
    }
  } catch (error) {
    ok = false
    console.warn('[bots] could not clear Home Chat ZIP failure note', error)
  }
  return ok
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
    turn.body.kind !== 'turn' ||
    turn.body.outcome !== 'success' ||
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
