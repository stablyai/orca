import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { nativeChatStructuredPrompt } from '../submit/native-chat-structured-composer-dispatch'
import { IMAGE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { savedForm } from '@/store/native-chat/drafts/native-chat-composer-draft-saved-form'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { JSONContent } from '@tiptap/react'
import { translate } from '@/i18n/i18n'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  readNativeChatReplyTarget,
  settleNativeChatReplySend
} from '@/store/native-chat/replies/native-chat-reply-target'
import {
  ordinaryQuestion,
  savedQuestions,
  savedQuestionOwner
} from '@/store/native-chat/drafts/saved-questions'
import { addressNativeChatReply } from '../submit/native-chat-structured-composer-reply'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'

export function questionOwner(transport: NativeChatStructuredComposerTransport): string {
  return savedQuestionOwner(transport.runtimeEnvironmentId, transport.sessionId)
}

export function plainDocument(node: JSONContent): boolean {
  return (
    ['doc', 'paragraph', 'text', 'hardBreak', IMAGE_REFERENCE_NODE].includes(node.type ?? '') &&
    (node.content?.every(plainDocument) ?? true)
  )
}

export function unsupportedQuestionNotice(): string {
  return translate(
    'components.native-chat.savedQuestions.unsupported',
    'Remove temporary or remote files, mentions and skills before saving. Text, quotes and saved local images are supported.'
  )
}
export function questionStorageError(): string {
  return translate(
    'components.native-chat.savedQuestions.error',
    'Could not update saved drafts. Check the list and try again.'
  )
}

/** Hide the menu outside the ordinary structured message field. With an empty field keep its place. */
export function saveQuestionAction(input: {
  transport?: NativeChatStructuredComposerTransport
  scope: string
  agent: AgentType
  editing: boolean
  starting: boolean
  room: boolean
  ownedByCard: boolean
  goal: boolean
  message: boolean
  draft: string
  hasImages: boolean
  preparing: boolean
  isComposing: () => boolean
  resetCaret: () => void
}): (() => Promise<void>) | null | undefined {
  const { transport, scope, agent, draft, preparing, isComposing, resetCaret } = input
  if (
    !transport?.questionEpoch ||
    input.editing ||
    input.starting ||
    input.room ||
    input.ownedByCard ||
    input.goal ||
    !input.message ||
    draft.trimStart().startsWith('/') ||
    scope !== structuredAgentSessionDraftScopeKey(transport.sessionId)
  ) {
    return undefined
  }
  return draft.trim() || input.hasImages
    ? () => saveComposerQuestion(transport, scope, agent, preparing, isComposing, resetCaret)
    : null
}

async function saveComposerQuestion(
  transport: NativeChatStructuredComposerTransport,
  scope: string,
  agent: AgentType,
  preparing: boolean,
  isComposing: () => boolean,
  resetCaret: () => void
): Promise<void> {
  const snapshot = readNativeChatComposerDraft(scope)
  const epoch = transport.questionEpoch
  if (!epoch || isComposing()) {
    return
  }
  const images = savedForm(snapshot)?.images ?? []
  const unsafeImages =
    snapshot.images.length > 0 &&
    (transport.runtime !== 'local' ||
      snapshot.owner?.executionHostId !== 'local' ||
      !images.length ||
      images.some(
        (image) => !image.path || image.connectionId || image.unavailableName !== undefined
      ))
  if (
    preparing ||
    unsafeImages ||
    snapshot.skillOrigin ||
    Object.keys(snapshot.pastedTextFiles ?? {}).length ||
    hasNativeChatStagedFiles(scope) ||
    hasRestoredNativeChatDraftPaths(scope) ||
    (snapshot.document && !plainDocument(snapshot.document))
  ) {
    transport.onError(unsupportedQuestionNotice())
    return
  }
  if (!ordinaryQuestion(snapshot.text, images)) {
    return
  }
  const reply = readNativeChatReplyTarget(scope)
  const message = addressNativeChatReply(transport, {
    text: snapshot.text,
    agent,
    target: reply,
    hasAttachments: images.length > 0,
    command: false
  })
  if ('error' in message) {
    transport.onError(message.error)
    return
  }
  try {
    transport.onError(null)
    await savedQuestions(questionOwner(transport), {
      kind: 'append',
      item: {
        id: createNonSecureContextUuid(),
        revision: 1,
        source: snapshot.savedAt,
        epoch,
        sequence: transport.questionSequence,
        text: nativeChatStructuredPrompt(message.text, images),
        images,
        document: reply ? undefined : snapshot.document
      }
    })
    if (
      !isComposing() &&
      readNativeChatComposerDraft(scope) === snapshot &&
      readNativeChatReplyTarget(scope) === reply &&
      clearNativeChatComposerDraftIfUnchanged(scope, snapshot)
    ) {
      if (reply) {
        settleNativeChatReplySend(scope, reply.id)
      }
      resetCaret()
    }
  } catch {
    transport.onError(questionStorageError())
  }
}
