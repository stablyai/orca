import { agentSessionDraftText } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { JSONContent } from '@tiptap/react'
import {
  nativeChatReplyTargetFromSentText,
  restoreNativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import { agentSessionAttachmentUploadIdOfPath } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  isAttachmentCardPath,
  nativeChatAttachmentSpans,
  type ChatAttachmentSpan
} from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatComposerDraftImage,
  NativeChatComposerDraftOwner
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { appendToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  isNativeChatStagedUploadPath,
  stageNativeChatDraftFile
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  structuredAgentSessionDraftScopeKey,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import { unavailableNativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { promptMarkersToImageReferences } from '../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  FILE_REFERENCE_NODE,
  promptLeafString,
  promptTextContent,
  seedPromptSkillReferences
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'

export function seedPromptFileReferences(
  document: JSONContent,
  spans: readonly ChatAttachmentSpan[],
  audio?: ReadonlyMap<number, string>,
  picked?: ReadonlyMap<number, string>
): JSONContent {
  if (spans.length === 0 || !document.content?.length) {
    return document
  }
  let offset = 0
  let spanIndex = 0
  const content = document.content.map((block, blockIndex) => {
    if (blockIndex > 0) {
      offset += 1
    }
    if (!block.content?.length) {
      return block
    }
    let changed = false
    const nextChildren = block.content.flatMap((child): JSONContent[] => {
      const value = promptLeafString(child.type, child.attrs, child.text)
      const nodeStart = offset
      const nodeEnd = offset + value.length
      offset = nodeEnd
      while (spanIndex < spans.length && spans[spanIndex]!.end <= nodeStart) {
        spanIndex += 1
      }
      if (child.type !== 'text' || !child.text) {
        return [child]
      }
      const next: JSONContent[] = []
      let localPos = 0
      while (spanIndex < spans.length) {
        const span = spans[spanIndex]!
        if (span.start >= nodeEnd) {
          break
        }
        if (span.start < nodeStart || span.end > nodeEnd) {
          spanIndex += 1
          continue
        }
        const localStart = span.start - nodeStart
        const localEnd = span.end - nodeStart
        if (localStart > localPos) {
          next.push({ type: 'text', text: child.text.slice(localPos, localStart) })
        }
        next.push({
          type: FILE_REFERENCE_NODE,
          attrs: {
            token: span.token,
            path: span.path,
            ...(!audio || picked?.get(span.start) === span.path
              ? { pickedFile: true }
              : audio.has(span.start)
                ? { audioSession: audio.get(span.start) }
                : {})
          }
        })
        localPos = localEnd
        spanIndex += 1
      }
      if (next.length === 0) {
        return [child]
      }
      changed = true
      if (localPos < child.text.length) {
        next.push({ type: 'text', text: child.text.slice(localPos) })
      }
      return next
    })
    return changed ? { ...block, content: nextChildren } : block
  })
  return { ...document, content }
}

export function structuredAgentSessionMessageText(body: AgentJournalMessageItem): string {
  return agentSessionDraftText(body)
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
  owner?: NativeChatComposerDraftOwner,
  pickedAudio?: readonly ChatAttachmentSpan[]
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
  const fileSpans = text.includes('@')
    ? nativeChatAttachmentSpans(
        text,
        (path) => isAttachmentCardPath(path) || isNativeChatStagedUploadPath(path)
      )
    : []
  let document = skills?.length || fileSpans.length > 0 ? promptTextContent(text) : undefined
  if (document && fileSpans.length > 0) {
    const audio = new Map<number, string>()
    let offset = sentText.length - sent.length
    const sessionId = structuredAgentSessionIdOfDraftScope(composerScopeKey)
    for (const block of blocks) {
      if (block.type !== 'text') {
        continue
      }
      if (sessionId && block.audioPath && offset >= 0) {
        const id = agentSessionAttachmentUploadIdOfPath(block.audioPath)
        if (id && !expiredUploadIds?.has(id)) {
          audio.set(
            promptMarkersToImageReferences(sentText.slice(0, offset), imageIds).length,
            sessionId
          )
        }
      }
      offset += block.text.length
    }
    const picked = new Map<number, string>()
    for (const span of pickedAudio ?? []) {
      const start = span.start + sentText.length - sent.length
      if (start >= 0 && sentText.startsWith(span.token, start)) {
        picked.set(
          promptMarkersToImageReferences(sentText.slice(0, start), imageIds).length,
          span.path
        )
      }
    }
    for (const span of fileSpans) {
      if (picked.get(span.start) === span.path) {
        stageNativeChatDraftFile(composerScopeKey, span.path)
      }
    }
    document = seedPromptFileReferences(document, fileSpans, audio, picked)
  }
  if (document && skills?.length) {
    document = seedPromptSkillReferences(document, skills)
  }
  // Stable image ids make repeated hand-back idempotent despite later typing.
  return appendToNativeChatComposerDraft(
    composerScopeKey,
    {
      text,
      images,
      ...(document ? { document } : {})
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
  replyCustody?: number | null,
  pickedAudio?: readonly ChatAttachmentSpan[]
): boolean {
  return returnMessageToComposer(
    structuredAgentSessionDraftScopeKey(sessionId),
    `returned-${clientMessageId}`,
    body.blocks,
    imageConnectionIds,
    expiredUploadIds,
    body.skills,
    replyCustody,
    undefined,
    pickedAudio
  )
}
