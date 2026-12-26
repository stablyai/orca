// Takes a failed notes hand-off's own additions out of the draft (its marked images, their chip
// tokens and separators, and its notes text) without disturbing pre-existing whitespace-only
// drafts, editor document structure, or concurrent user typing.

import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  slicePromptDocument,
  withoutImageReferenceNodes
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { imageReferenceToken } from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'

/** What one hand-off put in the draft: its marked images and the notes text after the message. */
export type NativeChatNotesAdded = { ids: readonly string[]; text: string }

type DraftSnap = Pick<ReturnType<typeof readNativeChatComposerDraft>, 'text' | 'document'>

export type OwnChip = {
  id: string
  before: DraftSnap
  replacedWhitespaceOnly: boolean
  prefix: string
  restoredTrailing: string
  trailingSpace: boolean
}

export type NativeChatNotesOwnWrites = {
  chips: OwnChip[]
  beforeNotes?: DraftSnap
  afterNotes?: string
}

/** Restores a pre-existing whitespace-only draft if a failed attach cleared it via chip cleanup. */
export function restoreWipedWhitespace(
  scopeKey: string,
  pre: ReturnType<typeof readNativeChatComposerDraft>
): void {
  if (pre.text === '' || pre.text.trim() !== '') {
    return
  }
  const now = readNativeChatComposerDraft(scopeKey)
  if (now.text === '' && !now.document && now.images.length === pre.images.length) {
    updateNativeChatComposerDraft(scopeKey, { text: pre.text, document: pre.document }, 'immediate')
  }
}

/** Records the exact token and separator an attach added so rollback removes nothing else. */
export function recordOwnChip(before: DraftSnap, now: DraftSnap, id: string): OwnChip {
  const token = imageReferenceToken(id)
  const at = now.text.indexOf(token)
  const base: OwnChip = {
    id,
    before,
    replacedWhitespaceOnly: false,
    prefix: '',
    restoredTrailing: '',
    trailingSpace: false
  }
  if (at === -1) {
    return base
  }
  const kept = before.text.trimEnd()
  const trimmed = before.text.slice(kept.length)
  if (kept === '') {
    if (at === 0 && before.text !== '' && !now.text.startsWith(before.text)) {
      return { ...base, replacedWhitespaceOnly: true }
    }
    const after = now.text.slice(at + token.length)
    return {
      ...base,
      trailingSpace: after.startsWith(' ') && now.text.slice(0, at) + after.slice(1) === before.text
    }
  }
  if (now.text.slice(0, at) === `${kept}\n\n`) {
    return { ...base, prefix: '\n\n', restoredTrailing: trimmed }
  }
  const after = now.text.slice(at + token.length)
  for (const prefix of ['', ' ']) {
    if (prefix && (at < prefix.length || now.text.slice(at - prefix.length, at) !== prefix)) {
      continue
    }
    for (const trailingSpace of [false, true]) {
      if (trailingSpace && !after.startsWith(' ')) {
        continue
      }
      if (
        now.text.slice(0, at - prefix.length) + after.slice(trailingSpace ? 1 : 0) ===
        before.text
      ) {
        return { ...base, prefix, trailingSpace }
      }
    }
  }
  return base
}

function removeOwnChip(scopeKey: string, chip: OwnChip): void {
  const token = imageReferenceToken(chip.id)
  const current = readNativeChatComposerDraft(scopeKey)
  const images = current.images.filter((image) => image.id !== chip.id)
  const at = current.text.indexOf(token)
  if (at === -1) {
    if (images.length !== current.images.length) {
      updateNativeChatComposerDraft(scopeKey, { images }, 'immediate')
    }
    return
  }
  if (chip.replacedWhitespaceOnly) {
    if (current.text === token) {
      updateNativeChatComposerDraft(
        scopeKey,
        { text: chip.before.text, document: chip.before.document, images },
        'immediate'
      )
      return
    }
    const nextText =
      chip.before.text + current.text.slice(0, at) + current.text.slice(at + token.length)
    const document = current.document
      ? withoutImageReferenceNodes(current.document, chip.id)
      : undefined
    updateNativeChatComposerDraft(scopeKey, { text: nextText, document, images }, 'immediate')
    return
  }
  const hasPrefix =
    chip.prefix.length > 0 &&
    at >= chip.prefix.length &&
    current.text.slice(at - chip.prefix.length, at) === chip.prefix
  const start = hasPrefix ? at - chip.prefix.length : at
  const end =
    at + token.length + (chip.trailingSpace && current.text[at + token.length] === ' ' ? 1 : 0)
  const restored = hasPrefix ? chip.restoredTrailing : ''
  const after = current.text.slice(end)
  const nextText = current.text.slice(0, start) + restored + after
  const document =
    nextText === ''
      ? undefined
      : current.document
        ? hasPrefix &&
          chip.prefix === '\n\n' &&
          after === '' &&
          (restored === '' || current.text.slice(start, start + restored.length) === restored)
          ? slicePromptDocument(current.document, 0, nextText.length)
          : withoutImageReferenceNodes(current.document, chip.id)
        : undefined
  updateNativeChatComposerDraft(scopeKey, { text: nextText, document, images }, 'immediate')
}

/** Takes one hand-off's own additions out of the draft, its notes text after the message and its
 *  marked images, leaving everything else (any typing, whitespace, filled images, document edits)
 *  as it is. */
export function takeOutNativeChatNotesHandOff(
  scopeKey: string,
  added: NativeChatNotesAdded,
  beforeText: string,
  own?: NativeChatNotesOwnWrites
): void {
  if (added.text) {
    const current = readNativeChatComposerDraft(scopeKey).text
    if (own?.beforeNotes && current === own.afterNotes) {
      const { text, document } = own.beforeNotes
      updateNativeChatComposerDraft(scopeKey, { text, document }, 'immediate')
    } else {
      // Whitespace the message box put after the notes text goes with it.
      const words = current.trimEnd()
      const text =
        words === added.text
          ? ''
          : words.endsWith(`\n\n${added.text}`)
            ? words.slice(0, words.length - added.text.length - 2)
            : null
      if (text !== null) {
        if (
          text === '' &&
          own?.beforeNotes &&
          own.beforeNotes.text !== '' &&
          own.beforeNotes.text.trim() === ''
        ) {
          updateNativeChatComposerDraft(
            scopeKey,
            { text: own.beforeNotes.text, document: own.beforeNotes.document },
            'immediate'
          )
        } else {
          setDraftWords(scopeKey, text)
        }
      }
    }
  }
  if (own) {
    for (const chip of own.chips.toReversed()) {
      removeOwnChip(scopeKey, chip)
    }
    return
  }
  for (const id of added.ids.toReversed()) {
    const token = imageReferenceToken(id)
    const current = readNativeChatComposerDraft(scopeKey)
    const at = current.text.indexOf(token)
    const prefix =
      at >= 2 &&
      current.text.slice(at - 2, at) === '\n\n' &&
      current.text.slice(0, at - 2) === beforeText
        ? '\n\n'
        : ''
    removeOwnChip(scopeKey, {
      id,
      before: { text: beforeText, document: undefined },
      replacedWhitespaceOnly: false,
      prefix,
      restoredTrailing: '',
      trailingSpace: false
    })
  }
}

/** The draft's words cut back to `text`, a prefix of them, keeping the editor's document for it. */
function setDraftWords(scopeKey: string, text: string): void {
  const { document } = readNativeChatComposerDraft(scopeKey)
  updateNativeChatComposerDraft(
    scopeKey,
    {
      text,
      document: text && document ? slicePromptDocument(document, 0, text.length) : undefined
    },
    'immediate'
  )
}
