// Keep additions replayable so late hydration and crash recovery merge returned text/images without replacing the draft.

import type { JSONContent } from '@tiptap/react'
import { promptTextContent, appendPromptDocumentText } from './native-chat-prompt-document-text'
import { appendReturnedDraftText } from '#shared/native-chat/input/drafts/returned-draft-text'
import { isLoneStructuredAgentSessionConversationCommand } from '#shared/agent-session/view/structured-agent-session-composer'
import { isPlainRecord } from '#shared/validation/plain-record'
import { basename } from '@/lib/path'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftImage,
  NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'

import {
  parseDraftOwner,
  pendingCreationId,
  type LaunchMoveTarget
} from './native-chat-draft-scope'

export function parseLaunchAddition(addition: Record<string, unknown>) {
  const { launchSource } = addition
  return typeof launchSource === 'string' && pendingCreationId(launchSource)
    ? {
        launchSource,
        owner: parseDraftOwner(addition.owner),
        transferId: typeof addition.transferId === 'string' ? addition.transferId : undefined
      }
    : {}
}

export type NativeChatComposerDraftAddition = {
  readonly owner?: NativeChatComposerDraftOwner
  readonly launchMoveTarget?: LaunchMoveTarget
  readonly launchSource?: string
  readonly transferId?: string
  readonly targetSelection?: NativeChatComposerDraft['targetSelection']
  readonly text?: string
  readonly document?: JSONContent
  readonly skillOrigin?: string
  readonly pastedTextFiles?: Readonly<Record<string, string>>
  readonly images?: readonly NativeChatComposerDraftImage[]
  /** Only an image the user attaches takes the place of a placeholder with its file name. */
  readonly fromUser?: boolean
  /** The held image the new ones go in front of, so they keep the order they were attached in. */
  readonly before?: string
  /** Placeholders the images with their ids fill; see `placeNativeChatComposerDraftAddition`. */
  readonly fills?: readonly string[]
}

/** A returned message, so a window with unsaved typing adds it instead of saving over it. */
export type ReturnedDraftAddition = {
  readonly addition: NativeChatComposerDraftAddition
  readonly owner?: NativeChatComposerDraftOwner
  readonly independent: boolean
  readonly savedAt?: number
}

export function isReturnedDraftAddition(value: unknown): value is ReturnedDraftAddition {
  return (
    isPlainRecord(value) && isPlainRecord(value.addition) && typeof value.independent === 'boolean'
  )
}

export function additionMetadata(
  base: NativeChatComposerDraft,
  addition: NativeChatComposerDraftAddition
) {
  if (!addition.transferId) {
    return {}
  }
  return {
    launchReceipt: addition.transferId,
    targetSelection: base.targetSelection ?? addition.targetSelection
  }
}

/** Assign matching placeholder ids once at attach time so replay preserves chip identity and fills each slot only once. */
export function placeNativeChatComposerDraftAddition(
  draft: NativeChatComposerDraft,
  addition: NativeChatComposerDraftAddition
): NativeChatComposerDraftAddition {
  if (!addition.fromUser || !addition.images) {
    return addition
  }
  const fills: string[] = []
  const images = addition.images.map((image) => {
    const placeholder = draft.images.find(
      (held) => held.unavailableName === basename(image.path) && !fills.includes(held.id)
    )
    if (!placeholder) {
      return image
    }
    fills.push(placeholder.id)
    return { ...image, id: placeholder.id }
  })
  return fills.length === 0 ? addition : { ...addition, images, fills }
}

export function hasReturnedDraftPrefix(
  draft: NativeChatComposerDraft,
  addition: NativeChatComposerDraftAddition
): boolean {
  if (!addition.text || !draft.text.startsWith(`${addition.text}\n\n`)) {
    return false
  }
  if (!addition.document) {
    return true
  }
  const blocks = addition.document.content ?? []
  const held = draft.document?.content ?? promptTextContent(draft.text).content ?? []
  return JSON.stringify(held.slice(0, blocks.length)) === JSON.stringify(blocks)
}

/** Deduplicate returned text and image identities so replay after a crash applies the addition once. */
export function withNativeChatComposerDraftAddition(
  draft: NativeChatComposerDraft,
  addition: NativeChatComposerDraftAddition
): Pick<
  NativeChatComposerDraft,
  'text' | 'images' | 'document' | 'skillOrigin' | 'pastedTextFiles'
> {
  // Launch moves are deduplicated by their receipt, including when joinPaneDrafts passes the source.
  if (addition.transferId || addition.launchMoveTarget) {
    return withIndependentNativeChatComposerDraft(draft, addition)
  }
  const fills = new Set(addition.fills)
  // An existing unique image id proves the addition already landed, regardless of later typing.
  if (
    addition.images?.some(({ id }) => !fills.has(id) && draft.images.some((held) => held.id === id))
  ) {
    return {
      text: draft.text,
      images: draft.images,
      document: draft.document,
      skillOrigin: draft.skillOrigin,
      pastedTextFiles: draft.pastedTextFiles
    }
  }
  const returned = addition.text ?? ''
  const kept = draft.text.trimEnd()
  const replaces = kept === '' || isLoneStructuredAgentSessionConversationCommand(kept)
  let text = appendReturnedDraftText(draft.text, returned)
  const returnedBlocks = addition.document?.content ?? []
  const heldBlocks = draft.document?.content ?? promptTextContent(draft.text).content ?? []
  // Equal visible tokens do not establish equal selected files.
  if (
    addition.document &&
    returned.trim() &&
    text === draft.text &&
    JSON.stringify(heldBlocks.slice(-returnedBlocks.length)) !== JSON.stringify(returnedBlocks)
  ) {
    text = `${kept}\n\n${returned}`
  }
  const images = [...draft.images]
  let at = addition.before ? images.findIndex((held) => held.id === addition.before) : -1
  for (const image of addition.images ?? []) {
    const { id } = image
    const held = images.findIndex((candidate) => candidate.id === id)
    if (fills.has(id) && held !== -1) {
      if (images[held].unavailableName !== undefined) {
        images[held] = image
      }
    } else if (at === -1) {
      images.push(image)
    } else {
      images.splice(at++, 0, image)
    }
  }
  const document =
    text === draft.text
      ? draft.document
      : addition.document
        ? replaces
          ? addition.document
          : {
              type: 'doc',
              content: [
                ...(appendPromptDocumentText(
                  draft.document ?? promptTextContent(draft.text),
                  draft.text,
                  kept
                )?.content ?? []),
                { type: 'paragraph' },
                ...returnedBlocks
              ]
            }
        : replaces
          ? promptTextContent(text)
          : appendPromptDocumentText(draft.document, draft.text, text)
  return {
    text,
    images,
    document,
    skillOrigin: replaces ? addition.skillOrigin : draft.skillOrigin,
    pastedTextFiles: { ...draft.pastedTextFiles, ...addition.pastedTextFiles }
  }
}

/** Independent contributions share resources, not submission identity. Evaluate membership at the actual write base. */
export function withIndependentNativeChatComposerDraft(
  base: NativeChatComposerDraft,
  contribution: NativeChatComposerDraftAddition
): NativeChatComposerDraft {
  const held = new Set(base.images.map((image) => image.id))
  const returned = contribution.text ?? ''
  const kept = base.text.trimEnd()
  const replaces = kept === '' || isLoneStructuredAgentSessionConversationCommand(kept)
  const text = returned.trim() === '' ? base.text : replaces ? returned : `${kept}\n\n${returned}`
  const document =
    text === base.text ||
    (!base.document && !contribution.document && !base.skillOrigin && !contribution.skillOrigin)
      ? base.document
      : replaces
        ? (contribution.document ?? promptTextContent(returned))
        : {
            type: 'doc',
            content: [
              ...(appendPromptDocumentText(
                base.document ?? promptTextContent(base.text),
                base.text,
                kept
              )?.content ?? []),
              { type: 'paragraph' },
              ...((contribution.document ?? promptTextContent(returned)).content ?? [])
            ]
          }
  return {
    text,
    document,
    skillOrigin: replaces ? contribution.skillOrigin : base.skillOrigin,
    images: [...base.images, ...(contribution.images ?? []).filter((image) => !held.has(image.id))],
    pastedTextFiles: { ...base.pastedTextFiles, ...contribution.pastedTextFiles }
  }
}
