// Hands finished notes to the chat's message box as ordinary content: one marked image per media
// item (or video frame), attached like a pasted picture, and the numbered notes as text in the
// message. From then on they are the draft's own text and images, kept like anything typed or
// pasted there; nothing about the notes is stored anywhere else.

import {
  nativeChatComposerDestinationIn,
  nativeChatComposerHandleForElement,
  nativeChatPrimaryComposerDestinationIn
} from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { removeImageWithReferences } from '../../composer/editor/native-chat-composer-image-references'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import { drawNativeChatNotesImage } from './native-chat-media-notes-draw'
import {
  NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES,
  reserveNativeChatMediaBytes
} from './native-chat-media-ledger'
import {
  NativeChatNotesBlockedError,
  NativeChatNotesBusyError,
  NativeChatNotesTooLargeError
} from './native-chat-notes-handoff-errors'
import {
  NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS,
  type NativeChatNotesBlocked
} from './native-chat-notes-reasons'
import {
  groupNativeChatNotesByFrame,
  nativeChatNoteTimeDigits,
  nativeChatNotesImageName,
  nativeChatNotesNumberedAfter,
  nativeChatNotesText,
  nativeChatPathFileName,
  nativeChatSentNotesNumberMax,
  nativeChatUniqueNotesImageName,
  type NativeChatMediaNote,
  type NativeChatNoteTimeDigits
} from './native-chat-media-notes'
import {
  recordOwnChip,
  restoreWipedWhitespace,
  takeOutNativeChatNotesHandOff,
  type NativeChatNotesAdded,
  type NativeChatNotesOwnWrites
} from './native-chat-notes-rollback'

export { nativeChatNotesCloseErrorText } from './native-chat-notes-handoff-errors'

/** One captured message box for a viewer: the exact draft scope and mounted element. */
export type NativeChatNotesDestination = {
  scopeKey: string
  element: HTMLElement
}

// A standalone comment box takes its own image notes without becoming a chat's paste or send target.
const notesBoxes = new WeakMap<HTMLElement, () => NativeChatComposerHandle | null>()

export function registerNativeChatNotesBox(
  element: HTMLElement,
  read: () => NativeChatComposerHandle | null
): () => void {
  notesBoxes.set(element, read)
  return () => {
    notesBoxes.delete(element)
  }
}

/** The standalone box or the chat's primary box, never a temporary queued-edit composer. */
export function nativeChatNotesPrimaryDestination(
  root: HTMLElement | null
): NativeChatNotesDestination | null {
  if (!root) {
    return null
  }
  const element = notesBoxes.has(root)
    ? root
    : nativeChatPrimaryComposerDestinationIn(root)?.element
  const scopeKey = element?.dataset.nativeChatComposerScope
  return element && scopeKey ? { scopeKey, element } : null
}

/** Whether `destination` is still mounted, visible, showing the same draft, and able to take notes
 *  right now. Returns its live handle (handles replace on re-render) or the blocking reason. */
export function nativeChatNotesDestinationStatus(
  destination: NativeChatNotesDestination | null
):
  | { ok: true; handle: NativeChatComposerHandle }
  | { ok: false; blocked: Exclude<NativeChatNotesBlocked, null> } {
  if (!destination) {
    return { ok: false, blocked: 'unavailable' }
  }
  const { element, scopeKey } = destination
  if (
    !element.isConnected ||
    element.dataset.nativeChatComposerScope !== scopeKey ||
    element.closest('[hidden], [inert]')
  ) {
    return { ok: false, blocked: 'unavailable' }
  }
  const readBox = notesBoxes.get(element)
  if (readBox) {
    const handle = readBox()
    return handle ? { ok: true, handle } : { ok: false, blocked: 'unavailable' }
  }
  const handle = nativeChatComposerHandleForElement(element)
  if (!handle) {
    return { ok: false, blocked: 'unavailable' }
  }
  // A queued message edit active in the same chat must finish before notes go into the draft.
  const root = element.closest<HTMLElement>('[data-native-chat-root]')
  const active = root ? nativeChatComposerDestinationIn(root) : null
  if (active && active.element !== element && active.handle.notesBlocked?.() === 'editing') {
    return { ok: false, blocked: 'editing' }
  }
  const blocked = handle.notesBlocked ? handle.notesBlocked() : 'command'
  return blocked === null ? { ok: true, handle } : { ok: false, blocked }
}

/** A drawable frame of the media and its natural size. */
export type NativeChatNotesFrameSource = (
  time: number | undefined
) => Promise<{ image: CanvasImageSource; width: number; height: number; release?: () => void }>

/** Media the viewer has read: its natural size, and the frame each note is drawn on. */
export type NativeChatMediaLoaded = {
  size: { width: number; height: number }
  frame: NativeChatNotesFrameSource
  /** Keeps the frames `frame` reads (and their memory share) for a hand-off until it calls the
   *  returned end, even if the viewer closes first. */
  hold?: () => () => void
}

// One media-work queue for the whole window: drawing marked images and capturing video frames never
// overlap, across viewers and chats, so at most one full-size canvas or capture is alive at a time.
let mediaWork: Promise<unknown> = Promise.resolve()

/** Runs `work` after every earlier marked-image job has finished. */
export function queueNativeChatMediaWork<T>(work: () => Promise<T>): Promise<T> {
  const run = mediaWork.then(work)
  // The tail keeps neither the result (a frame's PNG bytes) nor the error, only when it settled.
  mediaWork = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/** One frame's marked image, drawn and read ahead of any attach. */
type PreparedNotesImage = { png: Uint8Array<ArrayBuffer>; fileName: string }

/** Draws every marked image (one per frame), then saves and attaches them to `destination` back to
 *  back and appends the numbered notes after the message (journaled like any text the message box
 *  takes back). Drawing all of them first leaves no wait between one image going in and the next,
 *  so the box never holds some of a video's frames for long without the rest and their words.
 *  Nothing half-added: a failure takes back only this hand-off's own images and text, leaving user
 *  typing, whitespace and document edits untouched, and the notes stay in the viewer. */
export async function attachNativeChatNotes(args: {
  destination: NativeChatNotesDestination
  mediaName: string
  notes: readonly NativeChatMediaNote[]
  frame: NativeChatNotesFrameSource
  hold?: (() => () => void) | undefined
}): Promise<NativeChatNotesAdded> {
  const { destination } = args
  const before = readNativeChatComposerDraft(destination.scopeKey)
  const beforeText = before.text
  // A video's notes number on after any the message holds now, not only when the viewer opened:
  // another pass over the video since then may have added some. An image's keep the numbers its
  // marked copy was opened with, as they always have.
  const video = args.notes.some((note) => note.time !== undefined)
  const notes = video
    ? nativeChatNotesNumberedAfter(args.notes, nativeChatSentNotesNumberMax(beforeText))
    : [...args.notes]
  const groups = groupNativeChatNotesByFrame(notes)
  // Names the message's images already have: a frame added again gets its own.
  const taken = new Set(
    before.images.flatMap(({ path }) => (path ? [nativeChatPathFileName(path)] : []))
  )
  const ids: string[] = []
  // Each attached image's stored file name, in frame order.
  const storedNames: string[] = []
  const own: NativeChatNotesOwnWrites = { chips: [] }
  const stillTaking = (): NativeChatComposerHandle => {
    const status = nativeChatNotesDestinationStatus(destination)
    if (!status.ok) {
      throw new NativeChatNotesBlockedError(status.blocked)
    }
    return status.handle
  }
  let added: NativeChatNotesAdded | null = null
  // The prepared PNGs' share of the window's media ledger, held until this hand-off ends.
  const held: (() => void)[] = []
  // The frames drawn from stay, with their share, until this hand-off ends, should the viewer go.
  const frames = args.hold?.()
  if (frames) {
    held.push(frames)
  }
  try {
    const prepared: PreparedNotesImage[] = []
    // What this hand-off's own drawn images take of the share so far.
    let preparedBytes = 0
    // Named as the notes text names them, with the same digits for every frame.
    const digits = nativeChatNoteTimeDigits(notes)
    // One at a time, so only one full-size canvas exists at once; each keeps only its PNG bytes.
    // Frames go in time order, the order the notes text lists them.
    for (const group of groups) {
      stillTaking()
      const image = await queueNativeChatMediaWork(() =>
        prepareNotesImage(args, group, digits, taken)
      )
      taken.add(image.fileName)
      const release = reserveNativeChatMediaBytes('prepared', image.png.byteLength)
      if (!release) {
        // Kept frames have a share of their own, so only drawn images count here: this hand-off's
        // own past the whole share can never fit (too large); otherwise other hand-offs still
        // running hold the room, and it frees as they finish (busy).
        const own = preparedBytes + image.png.byteLength
        throw own > NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES
          ? new NativeChatNotesTooLargeError()
          : new NativeChatNotesBusyError()
      }
      held.push(release)
      prepared.push(image)
      preparedBytes += image.png.byteLength
    }
    for (const image of prepared) {
      const attach = stillTaking().attachGeneratedImage
      if (!attach) {
        throw new Error('This message box cannot take images.')
      }
      const pre = readNativeChatComposerDraft(destination.scopeKey)
      let id: string | null
      try {
        id = await attach(new Blob([image.png], { type: 'image/png' }), image)
      } catch (error) {
        restoreWipedWhitespace(destination.scopeKey, pre)
        throw error
      }
      // A chat that can't take images keeps no image, and so no notes text either.
      if (!id || !nativeChatNotesStillInDraft(destination.scopeKey, [id])) {
        restoreWipedWhitespace(destination.scopeKey, pre)
        // The box switched drafts while the copy was saved, and it landed in the one shown now: it
        // goes from there too.
        const shown = destination.element.dataset.nativeChatComposerScope
        if (
          id &&
          shown &&
          shown !== destination.scopeKey &&
          nativeChatNotesStillInDraft(shown, [id])
        ) {
          removeImageWithReferences(shown, null, id)
        }
        // A box that stopped taking notes meanwhile says why, rather than that the image failed.
        stillTaking()
        throw new Error('The marked image could not be attached.')
      }
      ids.push(id)
      const post = readNativeChatComposerDraft(destination.scopeKey)
      own.chips.push(recordOwnChip(pre, post, id))
      // The text quotes the name the image was stored under, should the store have named it.
      const stored = post.images.find((held) => held.id === id)?.path
      storedNames.push(stored ? nativeChatPathFileName(stored) : image.fileName)
    }
    stillTaking()
    const text = nativeChatNotesText(args.mediaName, notes, storedNames)
    // Always its own text after the message, even when the message already ends in the same words
    // (the same notes added twice): each marked image has its notes beside it.
    own.beforeNotes = readNativeChatComposerDraft(destination.scopeKey)
    const durable = appendToNativeChatComposerDraft(
      destination.scopeKey,
      { text },
      undefined,
      undefined,
      true
    )
    added = { ids, text }
    own.afterNotes = readNativeChatComposerDraft(destination.scopeKey).text
    // Not journaled, the words could be lost to a crash before the draft is saved: they stay in the
    // viewer instead, as a hand-back keeps its source when its destination isn't durable.
    if (!durable) {
      throw new Error('The notes text could not be saved with the message.')
    }
    return added
  } catch (error) {
    takeOutNativeChatNotesHandOff(destination.scopeKey, added ?? { ids, text: '' }, beforeText, own)
    throw error
  } finally {
    held.forEach((release) => release())
  }
}

/** One frame's marked image as PNG bytes, named after the media and the frame's time. */
async function prepareNotesImage(
  args: { mediaName: string; frame: NativeChatNotesFrameSource },
  group: readonly NativeChatMediaNote[],
  digits: NativeChatNoteTimeDigits,
  /** Names the message already has. */
  taken: ReadonlySet<string>
): Promise<PreparedNotesImage> {
  const time = group[0]?.time
  const drawable = await args.frame(time)
  try {
    if (drawable.width * drawable.height > NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS) {
      throw new NativeChatNotesTooLargeError()
    }
    const image = await drawNativeChatNotesImage(drawable.image, drawable, group)
    return {
      png: new Uint8Array(await image.arrayBuffer()),
      fileName: nativeChatUniqueNotesImageName(
        nativeChatNotesImageName(args.mediaName, time, digits),
        taken
      )
    }
  } finally {
    drawable.release?.()
  }
}

/** Whether every one of these marked images is still in the draft, unsent and not removed. */
export function nativeChatNotesStillInDraft(scopeKey: string, ids: readonly string[]): boolean {
  const held = new Set(readNativeChatComposerDraft(scopeKey).images.map(({ id }) => id))
  return ids.every((id) => held.has(id))
}
