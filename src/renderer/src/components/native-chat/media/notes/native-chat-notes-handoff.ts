// Hands finished notes to the chat's message box as ordinary content: one marked image per media
// item (or video frame), attached like a pasted picture, and the numbered notes as text in the
// message. From then on they are the draft's own text and images, kept like anything typed or
// pasted there; nothing about the notes is stored anywhere else.

import { nativeChatComposerDestinationIn } from '../../composer/focus/native-chat-composer-destination'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { slicePromptDocument } from '../../composer/editor/native-chat-prompt-document-text'
import { removeImageWithReferences } from '../../composer/editor/native-chat-composer-image-references'
import { imageReferenceToken } from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { drawNativeChatNotesImage } from './native-chat-media-notes-draw'
import {
  NativeChatNotesBlockedError,
  NativeChatNotesTooLargeError
} from './native-chat-notes-handoff-errors'
import {
  NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS,
  type NativeChatNotesBlocked
} from './native-chat-notes-reasons'
import {
  groupNativeChatNotesByFrame,
  nativeChatNoteTimesNeedTenths,
  nativeChatNotesText,
  type NativeChatMediaNote
} from './native-chat-media-notes'

export { NativeChatNotesTooLargeError }
export { nativeChatNotesCloseErrorText } from './native-chat-notes-handoff-errors'

/** `element`: the message box's mounted element. Its handle object is replaced as the box
 *  re-renders (attaching the marked image does), so the element is what tells one mounted box from
 *  another. */
export type NativeChatNotesComposer = {
  scopeKey: string
  handle: NativeChatComposerHandle
  element: HTMLElement
}

/** The chat's message box, found from inside its chat; null outside a chat or with no box. */
export function nativeChatNotesComposer(from: Element | null): NativeChatNotesComposer | null {
  const root = from?.closest<HTMLElement>('[data-native-chat-root]') ?? null
  const destination = root ? nativeChatComposerDestinationIn(root) : null
  const scopeKey = destination?.element.dataset.nativeChatComposerScope
  return destination && scopeKey
    ? { scopeKey, handle: destination.handle, element: destination.element }
    : null
}

/** The mounted message box of this draft, wherever it is now (it may have remounted); null when
 *  none is mounted. */
export function nativeChatNotesComposerForScope(scopeKey: string): NativeChatNotesComposer | null {
  for (const element of document.querySelectorAll<HTMLElement>(
    '[data-native-chat-composer-scope]'
  )) {
    if (element.dataset.nativeChatComposerScope !== scopeKey) {
      continue
    }
    const box = nativeChatNotesComposer(element)
    if (box?.scopeKey === scopeKey) {
      return box
    }
  }
  return null
}

/** What one hand-off put in the draft: its marked images and the notes text after the message. */
export type NativeChatNotesAdded = { ids: readonly string[]; text: string }

/** A drawable frame of the media and its natural size. */
export type NativeChatNotesFrameSource = (
  time: number | undefined
) => Promise<{ image: CanvasImageSource; width: number; height: number; release?: () => void }>

// One media-work queue for the whole window: drawing and saving marked images never overlap, across
// viewers and chats, so at most one full-size canvas and one encoded image are alive at a time.
let mediaWork: Promise<unknown> = Promise.resolve()

/** Runs `work` after every earlier marked-image job has finished. */
export function queueNativeChatMediaWork<T>(work: () => Promise<T>): Promise<T> {
  const run = mediaWork.then(work)
  mediaWork = run.catch(() => undefined)
  return run
}

/** Why this message box can't take notes now; null when it can. One that can't say (no
 *  notesBlocked) is treated as holding a command. */
export function nativeChatNotesBlockedIn(
  composer: NativeChatNotesComposer | null
): NativeChatNotesBlocked {
  if (!composer) {
    return 'unavailable'
  }
  return composer.handle.notesBlocked ? composer.handle.notesBlocked() : 'command'
}

/** Draws, saves and attaches one marked image per frame, then appends the numbered notes after the
 *  message (journaled like any text the message box takes back). Nothing half-added: a failure takes
 *  back the images already attached and the text, and the notes stay in the viewer. Before each
 *  image and before the text, the chat's shown message box is found again: one that went, was
 *  replaced, hidden or now shows another draft (a new-chat box reused for another chat) takes
 *  nothing more, and the one still there is asked whether it takes notes now, as that may change
 *  while the images are prepared. */
export async function attachNativeChatNotes(args: {
  composer: NativeChatNotesComposer
  mediaName: string
  notes: readonly NativeChatMediaNote[]
  frame: NativeChatNotesFrameSource
}): Promise<NativeChatNotesAdded> {
  const { composer } = args
  const root = composer.element.closest<HTMLElement>('[data-native-chat-root]')
  // For a failure's clean-up only: the blank line a chip added after these words goes with it.
  const beforeText = readNativeChatComposerDraft(composer.scopeKey).text
  const groups = groupNativeChatNotesByFrame(args.notes)
  const ids: string[] = []
  const own: NativeChatNotesOwnWrites = { words: beforeText, others: false }
  const words = (): string => readNativeChatComposerDraft(composer.scopeKey).text
  /** The same message box showing the same draft, as it is now (its handle is replaced as it
   *  re-renders). */
  const stillTaking = (): NativeChatComposerHandle => {
    const now = root?.isConnected ? nativeChatNotesComposer(root) : null
    if (now?.element !== composer.element || now.scopeKey !== composer.scopeKey) {
      throw new NativeChatNotesBlockedError('unavailable')
    }
    const blocked = nativeChatNotesBlockedIn(now)
    if (blocked !== null) {
      throw new NativeChatNotesBlockedError(blocked)
    }
    return now.handle
  }
  let added: NativeChatNotesAdded | null = null
  try {
    // One at a time, so only one full-size canvas exists at once.
    for (const group of groups) {
      stillTaking()
      const id = await queueNativeChatMediaWork(async () => {
        const drawable = await args.frame(group[0]?.time)
        try {
          if (drawable.width * drawable.height > NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS) {
            throw new NativeChatNotesTooLargeError()
          }
          const image = await drawNativeChatNotesImage(drawable.image, drawable, group)
          // Drawing took time: the box that takes the copy is the one shown now.
          const attach = stillTaking().attachGeneratedImage
          if (!attach) {
            throw new Error('This message box cannot take images.')
          }
          own.others ||= words() !== own.words
          return await attach(image)
        } finally {
          drawable.release?.()
        }
      })
      // A chat that can't take images keeps no image, and so no notes text either.
      if (!id || !nativeChatNotesStillInDraft(composer.scopeKey, [id])) {
        // The box switched drafts while the copy was saved, and it landed in the one shown now: it
        // goes from there too.
        const shown = composer.element.dataset.nativeChatComposerScope
        if (
          id &&
          shown &&
          shown !== composer.scopeKey &&
          nativeChatNotesStillInDraft(shown, [id])
        ) {
          removeImageWithReferences(shown, null, id)
        }
        // A box that stopped taking notes meanwhile says why, rather than that the image failed.
        stillTaking()
        throw new Error('The marked image could not be attached.')
      }
      ids.push(id)
      noteOwnChip(own, words(), id)
    }
    stillTaking()
    const precise = nativeChatNoteTimesNeedTenths(args.notes)
    const text = groups
      .map((group) => nativeChatNotesText(args.mediaName, group, precise))
      .join('\n\n')
    // Always its own text after the message, even when the message already ends in the same words
    // (the same notes added twice): each marked image has its notes beside it.
    own.beforeNotes = readNativeChatComposerDraft(composer.scopeKey)
    const durable = appendToNativeChatComposerDraft(
      composer.scopeKey,
      { text },
      undefined,
      undefined,
      true
    )
    added = { ids, text }
    own.afterNotes = words()
    // Not journaled, the words could be lost to a crash before the draft is saved: they stay in the
    // viewer instead, as a hand-back keeps its source when its destination isn't durable.
    if (!durable) {
      throw new Error('The notes text could not be saved with the message.')
    }
    return added
  } catch (error) {
    // With no text added yet, only the images (and the blank line a chip added) go.
    takeOutNativeChatNotesHandOff(composer.scopeKey, added ?? { ids, text: '' }, beforeText, own)
    throw error
  }
}

/** What the hand-off itself wrote, so taking it back touches nothing anyone else wrote meanwhile.
 *  `words`: the draft's words as the hand-off last left them; `others`: someone else wrote since it
 *  began; `beforeNotes`/`afterNotes`: the draft around appending the notes text. */
type NativeChatNotesOwnWrites = {
  words: string
  others: boolean
  beforeNotes?: Pick<ReturnType<typeof readNativeChatComposerDraft>, 'text' | 'document'>
  afterNotes?: string
}

/** A marked image's chip landed: the words are the hand-off's own when they are the last ones it
 *  left with only the chip (and the spaces or blank line around it) added. */
function noteOwnChip(own: NativeChatNotesOwnWrites, now: string, id: string): void {
  const token = imageReferenceToken(id)
  const at = now.indexOf(token)
  own.others ||=
    at === -1 ||
    !now.startsWith(own.words) ||
    now.slice(own.words.length, at).trim() !== '' ||
    !['', ' '].includes(now.slice(at + token.length))
  own.words = now
}

/** Takes one hand-off's own additions out of the draft, its notes text after the message and its
 *  marked images, leaving everything else (any typing, a filled image, the editor's document) as
 *  it is. `beforeText`: the words before the hand-off, so the blank line a chip added after them
 *  goes with the chip, unless someone else wrote meanwhile (`own`), whose spaces then stay. */
export function takeOutNativeChatNotesHandOff(
  scopeKey: string,
  added: NativeChatNotesAdded,
  beforeText: string,
  own?: NativeChatNotesOwnWrites
): void {
  const current = readNativeChatComposerDraft(scopeKey).text
  if (added.text && own?.beforeNotes && current === own.afterNotes) {
    // Nothing written since the notes text: the draft goes back to just before it, with the spaces
    // that appending trimmed from the end of the message.
    const { text, document } = own.beforeNotes
    updateNativeChatComposerDraft(scopeKey, { text, document }, 'immediate')
  } else {
    // Whitespace the message box put after the notes text goes with it.
    const words = current.trimEnd()
    const text = !added.text
      ? null
      : words === added.text
        ? ''
        : words.endsWith(`\n\n${added.text}`)
          ? words.slice(0, words.length - added.text.length - 2)
          : null
    if (text !== null) {
      setDraftWords(scopeKey, text)
    }
  }
  for (const id of added.ids) {
    removeImageWithReferences(scopeKey, null, id)
  }
  const left = readNativeChatComposerDraft(scopeKey).text
  if (
    !own?.others &&
    left !== beforeText &&
    left.startsWith(beforeText) &&
    left.slice(beforeText.length).trim() === ''
  ) {
    setDraftWords(scopeKey, beforeText)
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

/** Whether every one of these marked images is still in the draft, unsent and not removed. */
export function nativeChatNotesStillInDraft(scopeKey: string, ids: readonly string[]): boolean {
  const held = new Set(readNativeChatComposerDraft(scopeKey).images.map(({ id }) => id))
  return ids.every((id) => held.has(id))
}
