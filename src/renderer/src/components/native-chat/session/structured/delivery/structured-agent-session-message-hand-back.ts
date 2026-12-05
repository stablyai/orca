import {
  nativeChatReplyTargetFromSentText,
  restoreNativeChatReplyTarget
} from '../../../composer/reply/native-chat-reply-target'
import { agentSessionAttachmentUploadIdOfPath } from '../../../../../../../shared/agent-session/agent-session-attachments'
import type { AgentJournalMessageItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatComposerDraftImage,
  NativeChatComposerDraftOwner
} from '../../../drafts/native-chat-composer-draft-storage'
import { appendToNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import { unavailableNativeChatComposerDraftImage } from '../../../drafts/native-chat-composer-draft-persistence'
import { promptMarkersToImageReferences } from '../../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  promptTextContent,
  seedPromptSkillReferences
} from '../../../composer/editor/native-chat-prompt-document-text'

export function structuredAgentSessionMessageText(body: AgentJournalMessageItem): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Append returned input without replacing later typing; return true once durable. */
export function returnMessageToComposer(
  composerScopeKey: string,
  /** Unique to this message, so its images never collide with ones already attached. */
  attachmentIdPrefix: string,
  blocks: AgentJournalMessageItem['blocks'],
  /** Each image's SSH connection, in block order. */
  imageConnectionIds?: readonly (string | null)[],
  /** Uploads the host no longer stores: their chips come back asking to be attached again. */
  expiredUploadIds?: ReadonlySet<string>,
  skills?: AgentJournalMessageItem['skills'],
  /** The reply custody its send took the reply under, or null if it took none; absent when unknown
   *  (a message from an earlier session), where the strip returns unless the box holds another reply. */
  replyCustody?: number | null,
  /** For a chat whose tab may be gone, so its workspace's removal still finds the draft. */
  owner?: NativeChatComposerDraftOwner
): boolean {
  // Its `[Image #k]` markers become chips for its k-th image, by the ids its images get below.
  const imageIds = blocks.flatMap((block, index) =>
    block.type === 'image-ref' ? [`${attachmentIdPrefix}-${index}`] : []
  )
  let image = 0
  // Not the attachment hook's helper: its imports reach the store, whose teardown imports this.
  const images = blocks.flatMap((block, index): NativeChatComposerDraftImage[] => {
    if (block.type !== 'image-ref') {
      return []
    }
    const connectionId = imageConnectionIds?.[image++]
    if (!block.path) {
      return []
    }
    const id = `${attachmentIdPrefix}-${index}`
    const uploadId = agentSessionAttachmentUploadIdOfPath(block.path)
    return uploadId && expiredUploadIds?.has(uploadId)
      ? [unavailableNativeChatComposerDraftImage({ id, path: block.path })]
      : [{ id, path: block.path, ...(connectionId ? { connectionId } : {}) }]
  })
  // A returned reply comes back as the user's words with its reply strip; when the box already
  // answers another message, the words keep their quote so the context isn't lost.
  const sent = structuredAgentSessionMessageText({ kind: 'message', role: 'user', blocks })
  const { rest, target: reply } = nativeChatReplyTargetFromSentText(sent)
  const restored =
    reply !== null &&
    replyCustody !== null &&
    restoreNativeChatReplyTarget(composerScopeKey, reply, replyCustody)
  const sentText = reply && !restored ? sent : rest
  const text = promptMarkersToImageReferences(sentText, imageIds)
  if (text === '' && images.length === 0) {
    return true
  }
  // Stable image ids make repeated hand-back idempotent despite later typing.
  return appendToNativeChatComposerDraft(
    composerScopeKey,
    {
      text,
      images,
      ...(skills?.length
        ? { document: seedPromptSkillReferences(promptTextContent(text), skills) }
        : {})
    },
    owner
  )
}

/** Return unaccepted input to its conversation draft even when unmounted; true means durable. */
export function handBackStructuredAgentSessionMessage(
  sessionId: string,
  clientMessageId: string,
  body: AgentJournalMessageItem,
  imageConnectionIds?: readonly (string | null)[],
  expiredUploadIds?: ReadonlySet<string>,
  replyCustody?: number | null
): boolean {
  return returnMessageToComposer(
    structuredAgentSessionDraftScopeKey(sessionId),
    `returned-${clientMessageId}`,
    body.blocks,
    imageConnectionIds,
    expiredUploadIds,
    body.skills,
    replyCustody
  )
}
