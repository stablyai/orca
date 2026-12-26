import { join } from 'node:path'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionAttachmentExpiredError } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { agentSessionAttachmentClaimWithoutUploads } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore,
  type AgentSessionAttachmentClaimer
} from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { botItemCommentAttachmentBody, commentUploads } from './bot-item-comment-attachment-body'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotItemEvent } from '../../../shared/bots/items/bot-items'

export async function claimItemMailUploads(
  claim: AgentSessionAttachmentClaimer,
  root: string,
  sessionId: string,
  body: AgentJournalMessageItem,
  expired: Set<string>
): Promise<void> {
  let remaining = expired.size
    ? agentSessionAttachmentClaimWithoutUploads(root, body, expired)
    : body
  while (remaining.blocks.length > 0) {
    try {
      await claim(sessionId, remaining)
      return
    } catch (error) {
      if (!isAgentSessionAttachmentExpiredError(error)) {
        throw error
      }
      // Older mail can name files already lost. The other files still need the recipient's claim.
      const previous = expired.size
      for (const { uploadId } of error.expired) {
        expired.add(uploadId)
      }
      if (expired.size === previous) {
        throw error
      }
      remaining = agentSessionAttachmentClaimWithoutUploads(root, body, expired)
    }
  }
}

/** The uploads anyone's comments on these items name: `orca bot item show` prints them to the holder. */
export async function itemCommentUploads(
  items: BotItemsRemote,
  uids: readonly string[]
): Promise<string[]> {
  const root = getAgentSessionAttachmentStore()?.rootDir
  return root ? items.commentAttachmentUploads([...new Set(uids)], root) : []
}

/** As `itemCommentUploads`, for every open item these chats hold. */
export async function openItemUploads(
  items: BotItemsRemote,
  botId: string,
  chatIds: readonly string[]
): Promise<string[]> {
  const open = await items.openInChats(botId, chatIds, Number.MAX_SAFE_INTEGER)
  return itemCommentUploads(
    items,
    open.items.map(({ uid }) => uid)
  )
}

/** Lets a chat that takes items over open their earlier files; ones already gone are left out. */
export async function claimTakenOverItemUploads(
  sessionId: string,
  uploadIds: readonly string[]
): Promise<void> {
  const store = getAgentSessionAttachmentStore()
  const claim = getAgentSessionAttachmentClaimer()
  if (!store || !claim || uploadIds.length === 0) {
    return
  }
  const held = new Set(await store.claimedUploads(sessionId))
  const paths = uploadIds.filter((id) => !held.has(id)).map((id) => join(store.rootDir, id))
  if (paths.length > 0) {
    const body = botItemCommentAttachmentBody(paths.join('\n'), [])
    await claimItemMailUploads(claim, store.rootDir, sessionId, body, new Set())
  }
}

/** Lets a chat that is shown these events open the files their comments name. */
export async function claimShownCommentUploads(
  sessionId: string,
  events: readonly BotItemEvent[]
): Promise<void> {
  const root = getAgentSessionAttachmentStore()?.rootDir
  const uploads = root ? events.flatMap((event) => [...commentUploads(root, event)]) : []
  await claimTakenOverItemUploads(sessionId, uploads).catch((error: unknown) =>
    console.warn('[bots] could not claim a shown item’s files', error)
  )
}

/** A chat that takes an item for itself gets no mail, which claims the item's files otherwise. */
export async function claimSelfTakenItemUploads(
  botItems: OrcaRuntimeService['botItems'],
  items: BotItemsRemote,
  sessionId: string,
  from: Pick<BotItemRecord, 'chatId'>,
  to: Pick<BotItemRecord, 'uid' | 'chatId'>
): Promise<void> {
  if (from.chatId === to.chatId || botItems.chatRootOf(sessionId) !== to.chatId) {
    return
  }
  try {
    await claimTakenOverItemUploads(sessionId, await itemCommentUploads(items, [to.uid]))
  } catch (error) {
    console.warn('[bots] could not claim a taken item’s files', error)
  }
}

/** Lets the chat that replaces `replaced` open its open items' files. */
export async function claimReplacedChatItemUploads(
  botItems: OrcaRuntimeService['botItems'],
  botId: string,
  replaced: string,
  sessionId: string
): Promise<void> {
  try {
    const items = await botItems.existingStore()
    if (items) {
      const uploads = await openItemUploads(items, botId, [botItems.chatRootOf(replaced)])
      await claimTakenOverItemUploads(sessionId, uploads)
    }
  } catch (error) {
    console.warn('[bots] could not claim a replaced chat’s item files', error)
  }
}
