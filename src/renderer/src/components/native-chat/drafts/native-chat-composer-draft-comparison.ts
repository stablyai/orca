import { textLeftAfterSubmission } from '../../../../../shared/native-chat/input/drafts/submitted-draft-text'
import {
  sentNativeChatCitations,
  type NativeChatCitation
} from '../../../../../shared/native-chat/input/quotes/native-chat-citation'
import type { JSONContent } from '@tiptap/react'
import {
  promptTextContent,
  slicePromptDocument
} from '../composer/editor/native-chat-prompt-document-text'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftChange,
  NativeChatComposerDraftImage
} from './native-chat-composer-draft-storage'

/** Compare document values so adopting an equal editor copy cannot create a new unsaved change. */
export function sameNativeChatComposerDraftDocument(
  left: JSONContent | undefined,
  right: JSONContent | undefined
): boolean {
  return (
    left === right ||
    (left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right))
  )
}

export function sameNativeChatComposerDraftImages(
  left: readonly NativeChatComposerDraftImage[],
  right: readonly NativeChatComposerDraftImage[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (image, index) =>
        image.id === right[index].id &&
        image.path === right[index].path &&
        image.connectionId === right[index].connectionId &&
        image.unavailableName === right[index].unavailableName
    )
  )
}

export function samePastedTextFiles(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined
): boolean {
  if (left === right) {
    return true
  }
  const keys = Object.keys(left ?? {})
  return (
    keys.length === Object.keys(right ?? {}).length &&
    keys.every((key) => right && Object.hasOwn(right, key) && left?.[key] === right[key])
  )
}

/** The quote sources a draft change leaves: what the change names, or, once the words changed, the
 *  quotes those words still carry. */
export function nextNativeChatComposerDraftCitations(
  change: Pick<NativeChatComposerDraftChange, 'citations'>,
  current: NativeChatComposerDraft,
  text: string
): readonly NativeChatCitation[] | undefined {
  const held = 'citations' in change ? change.citations : current.citations
  return text === current.text ? held : sentNativeChatCitations(text, held)
}

/** After acceptance, keep inserted text and newly attached images; return null for other edits so the current draft stays intact. */
export function nativeChatComposerDraftLeftAfterSend(
  current: NativeChatComposerDraft,
  sent: NativeChatComposerDraft
): NativeChatComposerDraft | null {
  if (
    current.text === sent.text &&
    !sameNativeChatComposerDraftDocument(
      current.document ?? promptTextContent(current.text),
      sent.document ?? promptTextContent(sent.text)
    )
  ) {
    return null
  }
  const left = textLeftAfterSubmission(current.text, sent.text)
  if (!left) {
    return null
  }
  const citations = sentNativeChatCitations(left.text, current.citations)
  return {
    text: left.text,
    ...(current.document
      ? { document: slicePromptDocument(current.document, left.from, left.to) }
      : {}),
    ...(current.pastedTextFiles ? { pastedTextFiles: current.pastedTextFiles } : {}),
    ...(citations.length ? { citations } : {}),
    images: current.images.filter((image) => !sent.images.some((held) => held.id === image.id))
  }
}
