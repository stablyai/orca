import { join } from 'node:path'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionAttachmentExpiredError } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { agentSessionAttachmentClaimWithoutUploads } from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore,
  type AgentSessionAttachmentClaimer
} from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { botItemCommentAttachmentBody } from './bot-item-comment-attachment-body'
import type { BotItemsRemote } from './bot-items-ops'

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

/** As `itemCommentUploads`, for the `total` open items these chats hold. */
export async function openItemUploads(
  items: BotItemsRemote,
  botId: string,
  chatIds: readonly string[],
  total: number
): Promise<string[]> {
  const open = await items.openInChats(botId, chatIds, total)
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
