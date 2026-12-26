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

type BotItemComment = Pick<BotItemEventRecord, 'kind' | 'data'>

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

/** The uploads this event names, when it is a comment. */
export function commentUploads(root: string, event: BotItemComment): Set<string> {
  const body = commentAttachmentBody(event)
  return body ? agentSessionAttachmentReferences(root, body) : new Set()
}

export function ownerCommentAttachmentBody(
  event: BotItemEventRecord
): AgentJournalMessageItem | null {
  return event.actor.kind === 'owner' ? commentAttachmentBody(event) : null
}
