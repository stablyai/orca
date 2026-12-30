import { textLeftAfterSubmission } from '../../../../../shared/native-chat/input/drafts/submitted-draft-text'
import type { JSONContent } from '@tiptap/react'
import { promptTextContent, slicePromptDocument } from './native-chat-prompt-document-text'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftImage,
  NativeChatComposerTargetSelection
} from './native-chat-composer-draft-storage'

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

export function sameNativeChatComposerDraftContent(
  left: NativeChatComposerDraft,
  right: NativeChatComposerDraft
): boolean {
  return (
    left.text === right.text &&
    left.skillOrigin === right.skillOrigin &&
    sameNativeChatComposerDraftImages(left.images, right.images) &&
    samePastedTextFiles(left.pastedTextFiles, right.pastedTextFiles) &&
    sameNativeChatComposerDraftDocument(left.document, right.document)
  )
}

export function sameNativeChatComposerTargetSelection(
  left: NativeChatComposerTargetSelection | undefined,
  right: NativeChatComposerTargetSelection | undefined
): boolean {
  if (left === right) {
    return true
  }
  return (
    !!left &&
    !!right &&
    left.agent === right.agent &&
    left.permissionMode === right.permissionMode &&
    left.modelLabel === right.modelLabel &&
    left.pickedFromAgent === right.pickedFromAgent &&
    left.pickedOnHost === right.pickedOnHost &&
    samePastedTextFiles(left.options, right.options)
  )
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
  return {
    text: left.text,
    ...(current.document
      ? { document: slicePromptDocument(current.document, left.from, left.to) }
      : {}),
    ...(current.pastedTextFiles ? { pastedTextFiles: current.pastedTextFiles } : {}),
    images: current.images.filter((image) => !sent.images.some((held) => held.id === image.id))
  }
}
