import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../shared/agent-session/agent-session-attachments'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionAttachmentReferences } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  botItemCommentImages,
  type BotItemCommentImage
} from '../../../shared/bots/items/bot-items'
import type { BotItemEventRecord } from './bot-items-schema'

export function botItemCommentAttachmentBody(
  text: string,
  images: readonly Pick<BotItemCommentImage, 'path'>[]
): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text },
      ...images.map(({ path }) => ({ type: 'image-ref' as const, path }))
    ]
  }
}

type BotItemComment = Pick<BotItemEventRecord, 'kind' | 'data' | 'actor'>

/** Null unless the event is a comment that may name an attachment. */
function commentAttachmentBody(event: BotItemComment): AgentJournalMessageItem | null {
  if (event.kind !== 'commented') {
    return null
  }
  const text = typeof event.data.text === 'string' ? event.data.text : ''
  const images = botItemCommentImages(event.data)
  return images.length > 0 || text.toLowerCase().includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME)
    ? botItemCommentAttachmentBody(text, images)
    : null
}

/** An upload a comment names. The host admits an owner's files and every image; a path in a bot's text
 *  may be any chat's, so `writerChatId` has yet to prove it. */
export type CommentUpload = { uploadId: string; admitted: boolean; writerChatId: string | null }

/** The uploads this event names, when it is a comment. */
export function commentUploads(root: string, event: BotItemComment): CommentUpload[] {
  const body = commentAttachmentBody(event)
  if (!body) {
    return []
  }
  const { actor } = event
  const images = { ...body, blocks: body.blocks.filter(({ type }) => type === 'image-ref') }
  const named = agentSessionAttachmentReferences(root, body)
  const admitted = actor.kind === 'owner' ? named : agentSessionAttachmentReferences(root, images)
  return [...named].map((uploadId) => ({
    uploadId,
    admitted: admitted.has(uploadId),
    writerChatId: actor.kind === 'bot' ? actor.chatId : null
  }))
}

export function ownerCommentAttachmentBody(
  event: BotItemEventRecord
): AgentJournalMessageItem | null {
  return event.actor.kind === 'owner' ? commentAttachmentBody(event) : null
}
