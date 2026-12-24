import type { JSONContent } from '@tiptap/react'
import { nativeChatPastedTextToken } from '../paste/native-chat-pasted-text-reference'
import { textLeftAfterSubmission } from '../../../../../shared/native-chat/input/drafts/submitted-draft-text'
import {
  promptTextContent,
  slicePromptDocument
} from '../composer/editor/native-chat-prompt-document-text'
import { withNativeChatComposerDraftAddition } from './native-chat-composer-draft-addition'
import {
  sameNativeChatComposerDraftDocument,
  sameNativeChatComposerDraftImages,
  samePastedTextFiles
} from './native-chat-composer-draft-comparison'
import type {
  NativeChatComposerDraftImage as Image,
  StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'

const EMPTY: Draft = { text: '', images: [], savedAt: 0 }

export function joinPaneDrafts(destination: Draft | null, source: Draft): Draft {
  if (!destination) {
    return source
  }
  const images = source.images.filter(
    (image) => !destination.images.some((other) => other.id === image.id)
  )
  return {
    ...source,
    ...destination,
    ...withNativeChatComposerDraftAddition(destination, { ...source, images }),
    // A choice made in the moving conversation takes precedence over one left at its old address.
    targetSelection: source.targetSelection ?? destination.targetSelection,
    savedAt: Math.max(source.savedAt, destination.savedAt)
  }
}

function sameText(left: Draft, right: Draft): boolean {
  return (
    left.text === right.text &&
    left.skillOrigin === right.skillOrigin &&
    sameNativeChatComposerDraftDocument(left.document, right.document)
  )
}

function insertEdit(
  latest: Draft,
  input: Draft,
  at: number,
  edit: { from: number; to: number; text: string }
) {
  const text = latest.text.slice(0, at) + edit.text + latest.text.slice(at)
  if (!input.document && !latest.document) {
    return { text, document: undefined, skillOrigin: undefined }
  }
  const base = latest.document ?? promptTextContent(latest.text)
  const user = input.document ?? promptTextContent(input.text)
  const content: JSONContent[] = []
  for (const fragment of [
    slicePromptDocument(base, 0, at),
    slicePromptDocument(user, edit.from, edit.to),
    slicePromptDocument(base, at, latest.text.length)
  ]) {
    const [first, ...rest] = fragment.content ?? []
    if (!first) {
      continue
    }
    const previous = content.pop()
    content.push(
      previous
        ? { ...previous, content: [...(previous.content ?? []), ...(first.content ?? [])] }
        : first,
      ...rest
    )
  }
  return {
    text,
    document: { type: 'doc', content },
    skillOrigin: at === 0 ? input.skillOrigin : latest.skillOrigin
  }
}

function justInsertion(input: Draft, edit: { text: string; to: number }) {
  const text = edit.text.replace(/^\n\n/, '')
  const document =
    input.document && slicePromptDocument(input.document, edit.to - text.length, edit.to)
  return { text, document, skillOrigin: undefined }
}

function editedText(base: Draft, input: Draft, latest: Draft) {
  if (sameText(base, latest) || sameText(input, latest)) {
    return input
  }
  if (sameText(base, input)) {
    return latest
  }
  const local = textLeftAfterSubmission(input.text, base.text)
  const other = textLeftAfterSubmission(latest.text, base.text)
  if (base.text && local?.text) {
    if (!latest.text) {
      return justInsertion(input, local)
    }
    const at = other
      ? local.from + (other.from <= local.from ? other.text.length : 0)
      : local.from === 0
        ? 0
        : latest.text.length
    return insertEdit(latest, input, at, local)
  }
  if (!input.text) {
    return other?.text ? justInsertion(latest, other) : latest
  }
  // An insertion outside the locally replaced or deleted range still has an unambiguous position.
  if (base.text && other?.text) {
    const suffix = base.text.slice(other.from)
    if (input.text.startsWith(base.text.slice(0, other.from))) {
      return insertEdit(input, latest, other.from, other)
    }
    if (input.text.endsWith(suffix)) {
      return insertEdit(input, latest, input.text.length - suffix.length, other)
    }
  }
  // Independent replacements cannot be collapsed into a single edit without losing one writer.
  return withNativeChatComposerDraftAddition(latest, {
    text: input.text,
    document: input.document,
    skillOrigin: input.skillOrigin
  })
}

function editedImages(base: Draft, input: Draft, latest: Draft): readonly Image[] {
  if (sameNativeChatComposerDraftImages(base.images, latest.images)) {
    return input.images
  }
  const images = new Map(latest.images.map((image) => [image.id, image]))
  for (const held of base.images) {
    if (!input.images.some((image) => image.id === held.id)) {
      images.delete(held.id)
    }
  }
  for (const image of input.images) {
    const held = base.images.find((other) => other.id === image.id)
    if (!held || !sameNativeChatComposerDraftImages([held], [image])) {
      images.set(image.id, image)
    }
  }
  return [...images.values()]
}

function editedPastes(base: Draft, input: Draft, latest: Draft, text: string) {
  const files = { ...latest.pastedTextFiles }
  for (const [id, path] of Object.entries(input.pastedTextFiles ?? {})) {
    if (path !== base.pastedTextFiles?.[id]) {
      files[id] = path
    }
  }
  return Object.fromEntries(
    Object.entries(files).filter(([id]) => text.includes(nativeChatPastedTextToken(id)))
  )
}

/** Apply only changes since the optimistic move to the two records actually read in storage. */
export function rebasePaneDraft(
  shown: Draft | null,
  edited: Draft | null,
  stored: Draft | null,
  useCommittedText = false
): Draft | null {
  const base = shown ?? EMPTY
  const input = edited ?? EMPTY
  const latest = stored ?? EMPTY
  if (
    sameText(base, latest) &&
    samePastedTextFiles(base.pastedTextFiles, latest.pastedTextFiles) &&
    sameNativeChatComposerDraftImages(base.images, latest.images) &&
    JSON.stringify(base.targetSelection) === JSON.stringify(latest.targetSelection)
  ) {
    return edited
  }
  const { text, document, skillOrigin } = useCommittedText ? input : editedText(base, input, latest)
  const images = editedImages(base, input, latest)
  const targetSelection =
    JSON.stringify(input.targetSelection) === JSON.stringify(base.targetSelection)
      ? latest.targetSelection
      : input.targetSelection
  if (!text && !images.length && !targetSelection) {
    return null
  }
  return {
    text,
    document,
    skillOrigin,
    images,
    targetSelection,
    pastedTextFiles: editedPastes(base, input, latest, text),
    owner: input.owner ?? base.owner ?? latest.owner,
    savedAt: Math.max(input.savedAt, latest.savedAt)
  }
}
