// Notes on an image or a video frame: a numbered pin or box in coordinates relative to the media,
// so zoom, pan and window size never move a mark.

import { GENERATED_NOTE_IMAGE_MAX_EDGE } from '../../../../../../shared/native-chat/media-notes/generated-note-image'
import { AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'

export type NativeChatNoteMark =
  | { kind: 'pin'; x: number; y: number }
  | { kind: 'box'; x: number; y: number; width: number; height: number }

/** Where the media being annotated comes from: a file (on this computer or a paired one), or a URL. */
export type NativeChatNotesSource = { path?: string; url?: string; connectionId?: string }

export type NativeChatMediaNote = {
  id: string
  /** 1-based; continues after marks already drawn into a sent copy. */
  number: number
  text: string
  mark: NativeChatNoteMark
  /** Seconds into a video; absent for an image. */
  time?: number
}

/** Outputs are drawn at most this long on their long edge, the size agents read images at. */
export const NATIVE_CHAT_NOTE_IMAGE_MAX_EDGE = GENERATED_NOTE_IMAGE_MAX_EDGE
/** Characters one note may hold; the note editor stops taking text here. */
export const NATIVE_CHAT_NOTE_TEXT_MAX = 2000
/** Distinct video frames one message may carry. */
export const NATIVE_CHAT_NOTE_MAX_FRAMES = 8

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

/** A box from two corners in either order; a drag shorter than `minSize` (relative) is a pin. */
export function nativeChatNoteMarkFromDrag(
  start: { x: number; y: number },
  end: { x: number; y: number },
  minSize = 0.01
): NativeChatNoteMark {
  const x = clamp01(Math.min(start.x, end.x))
  const y = clamp01(Math.min(start.y, end.y))
  const width = clamp01(Math.max(start.x, end.x)) - x
  const height = clamp01(Math.max(start.y, end.y)) - y
  if (width < minSize && height < minSize) {
    return { kind: 'pin', x: clamp01(start.x), y: clamp01(start.y) }
  }
  return { kind: 'box', x, y, width, height }
}

/** Moves a mark by a relative step, keeping it on the media. */
export function moveNativeChatNoteMark(
  mark: NativeChatNoteMark,
  dx: number,
  dy: number
): NativeChatNoteMark {
  if (mark.kind === 'pin') {
    return { kind: 'pin', x: clamp01(mark.x + dx), y: clamp01(mark.y + dy) }
  }
  return {
    ...mark,
    x: Math.min(1 - mark.width, Math.max(0, mark.x + dx)),
    y: Math.min(1 - mark.height, Math.max(0, mark.y + dy))
  }
}

// Clamping a box to 1 - width can round its original edge by a few floating-point steps.
const sameCoordinate = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9

export function nativeChatSameNoteMark(a: NativeChatNoteMark, b: NativeChatNoteMark): boolean {
  if (!sameCoordinate(a.x, b.x) || !sameCoordinate(a.y, b.y)) {
    return false
  }
  if (a.kind === 'box' && b.kind === 'box') {
    return sameCoordinate(a.width, b.width) && sameCoordinate(a.height, b.height)
  }
  return a.kind === b.kind
}

/** Numbers notes 1…n after `offset` in their current order. */
export function renumberNativeChatNotes<T extends NativeChatMediaNote>(
  notes: readonly T[],
  offset = 0
): T[] {
  return notes.map((note, index) => ({ ...note, number: offset + index + 1 }))
}

/** `notes` numbered on after `after` when their numbers would repeat ones already in the message
 *  (another hand-off added notes since these were numbered); otherwise as they are. Order kept. */
export function nativeChatNotesNumberedAfter<T extends NativeChatMediaNote>(
  notes: readonly T[],
  after: number
): T[] {
  const lowest = notes.reduce((min, note) => Math.min(min, note.number), Infinity)
  if (notes.length === 0 || lowest > after) {
    return [...notes]
  }
  const byNumber = [...notes].sort((a, b) => a.number - b.number)
  const next = new Map(byNumber.map((note, index) => [note.id, after + index + 1]))
  return notes.map((note) => ({ ...note, number: next.get(note.id) ?? note.number }))
}

/** Whether two note times are the same frame; two images (no time) are the same media. A note's
 *  time is the paused playhead to the millisecond, so that millisecond is the frame's identity:
 *  the same for every check, never shared by two frames even at high frame rates, and transitive,
 *  so a capture, its notes' group and the marks shown on it always agree. */
export function nativeChatSameNoteFrame(a: number | undefined, b: number | undefined): boolean {
  return (
    a === b || (a !== undefined && b !== undefined && Math.round(a * 1000) === Math.round(b * 1000))
  )
}

/** Notes grouped by video frame (images have one group): frames in time order, each frame's notes
 *  in the order they were made. */
export function groupNativeChatNotesByFrame<T extends NativeChatMediaNote>(
  notes: readonly T[]
): T[][] {
  const groups: T[][] = []
  for (const note of notes) {
    const group = groups.find((candidate) => nativeChatSameNoteFrame(candidate[0]?.time, note.time))
    if (group) {
      group.push(note)
    } else {
      groups.push([note])
    }
  }
  // Stable, so images (no time) and equal times keep their order.
  return groups.sort((a, b) => (a[0]?.time ?? 0) - (b[0]?.time ?? 0))
}

/** Digits after the second a time is shown with: 0 ("0:02"), 1 ("0:02.4"), 2 or 3. */
export type NativeChatNoteTimeDigits = 0 | 1 | 2 | 3

const toMilliseconds = (time: number): number => Math.max(0, Math.round(time * 1000))

/** "0:02", "0:02.4", "0:02.41" or "0:02.413": the time cut (not rounded) to `digits`. */
export function formatNativeChatNoteTime(time: number, digits: NativeChatNoteTimeDigits): string {
  const ms = toMilliseconds(time)
  const whole = Math.floor(ms / 1000)
  const minutes = Math.floor(whole / 60)
  const seconds = String(whole % 60).padStart(2, '0')
  const fraction =
    digits > 0
      ? `.${String(ms % 1000)
          .padStart(3, '0')
          .slice(0, digits)}`
      : ''
  return `${minutes}:${seconds}${fraction}`
}

/** The fewest digits that give every noted frame its own time: whole seconds when no two share
 *  one, tenths when two share a second, and so on to the millisecond that names a frame. */
export function nativeChatNoteTimeDigits(
  notes: readonly NativeChatMediaNote[]
): NativeChatNoteTimeDigits {
  const frames = groupNativeChatNotesByFrame(notes).flatMap((group) =>
    group[0]?.time === undefined ? [] : [toMilliseconds(group[0].time)]
  )
  for (const digits of [0, 1, 2] as const) {
    const unit = 10 ** (3 - digits)
    if (new Set(frames.map((ms) => Math.floor(ms / unit))).size === frames.length) {
      return digits
    }
  }
  return 3
}

const noteLine = (note: NativeChatMediaNote): string =>
  `${note.number}. ${note.text.trim().replace(/\r?\n/g, ' ')}`

/** The words the agent receives with the marked images. An image: one head and its notes. A video:
 *  one head, then each frame in time order with its time and its image's file name, then the notes
 *  on it. Times use the fewest digits that keep every frame's apart. `frameNames`, in frame order:
 *  the names the images were stored under, where they differ from the ones asked for. */
export function nativeChatNotesText(
  mediaName: string,
  notes: readonly NativeChatMediaNote[],
  frameNames: readonly (string | undefined)[] | null = []
): string {
  const groups = groupNativeChatNotesByFrame(notes)
  const media = nativeChatOneLineName(mediaName)
  if (groups.every((group) => group[0]?.time === undefined)) {
    if (frameNames === null) {
      // A clipboard copy has no marked image. Keep each location relative to the original.
      const percent = (value: number): string => `${Number((value * 100).toFixed(4))}%`
      return [
        `Notes on ${media} (positions from top left):`,
        ...notes.map(({ number, text, mark }) => {
          const origin = `x=${percent(mark.x)}, y=${percent(mark.y)}`
          const size =
            mark.kind === 'box'
              ? `, width=${percent(mark.width)}, height=${percent(mark.height)}`
              : ''
          return `${number}. [${mark.kind} ${origin}${size}] ${text.trim().replace(/\r?\n/g, ' ')}`
        })
      ].join('\n')
    }
    return [
      `Notes on ${media} (numbered marks in the attached image):`,
      ...groups.flat().map(noteLine)
    ].join('\n')
  }
  const digits = nativeChatNoteTimeDigits(notes)
  const frames = groups.flatMap((group, index) => {
    const time = group[0]?.time ?? 0
    const at = formatNativeChatNoteTime(time, digits)
    // Null names: no image was saved (the notes were copied), so the frame goes by its time.
    const name =
      frameNames === null
        ? null
        : nativeChatOneLineName(frameNames[index] ?? nativeChatNotesImageName(media, time, digits))
    return [name ? `At ${at} (${name}):` : `At ${at}:`, ...group.map(noteLine)]
  })
  return [`Notes on ${media}:`, ...frames].join('\n')
}

/** The head of an image's notes. */
const SENT_IMAGE_NOTES_HEAD = /^Notes on .+ \(numbered marks in the attached image\):$/
/** The head of a video's notes, always followed by its first frame's head. */
const SENT_VIDEO_NOTES_HEAD = /^Notes on .+:$/
/** A video frame's head, "At 0:01.2 (name.png):", whatever name the image was stored under. */
const SENT_FRAME_NOTES_HEAD = /^At \d+:\d{2}(?:\.\d{1,3})?(?: \(.+\))?:$/

/** The highest note number already drawn into the marked images of a sent message, read from the
 *  notes text it carries, so new notes on one of those images continue after it. A frame's head
 *  counts only inside a video's notes, so a line of the user's own such as "At 1:05:" over a
 *  numbered list is not taken for one. */
export function nativeChatSentNotesNumberMax(text: string): number {
  let max = 0
  // 'video' is a video's head, waiting for its first frame; 'image' and 'frame' take numbered lines.
  let state: 'none' | 'video' | 'image' | 'frame' = 'none'
  for (const line of text.split(/\r?\n/)) {
    const numbered = state === 'image' || state === 'frame' ? /^(\d+)\. /.exec(line) : null
    if (numbered) {
      max = Math.max(max, Number(numbered[1]))
    } else if (SENT_IMAGE_NOTES_HEAD.test(line)) {
      state = 'image'
    } else if ((state === 'video' || state === 'frame') && SENT_FRAME_NOTES_HEAD.test(line)) {
      state = 'frame'
    } else {
      state = SENT_VIDEO_NOTES_HEAD.test(line) ? 'video' : 'none'
    }
  }
  return max
}

/** `dashboard.png` gives `dashboard-notes.png`; notes on that copy give `dashboard-notes-2.png`, then
 *  `-3`, so a copy of a copy never reads `-notes-notes`. A video frame adds its time as the notes
 *  text writes it: `demo.mp4` at 0:01.2 gives `demo-0_01.2s-notes.png`. */
export function nativeChatNotesImageName(
  mediaName: string,
  time: number | undefined,
  digits: NativeChatNoteTimeDigits = 0
): string {
  const stem = nativeChatOneLineName(mediaName).replace(/\.[^.]+$/, '')
  const marked = /^(.+)-notes(?:-(\d+))?$/.exec(stem)
  const base = marked ? marked[1] : stem
  const generation = marked ? Number(marked[2] ?? 1) + 1 : 1
  const frame =
    time === undefined ? '' : `-${formatNativeChatNoteTime(time, digits).replace(':', '_')}s`
  const tail = `${frame}-notes${generation > 1 ? `-${generation}` : ''}.png`
  // The store cuts a long name to its byte limit from the end, which would take the frame's time
  // and any `-N` with it: the media's name is shortened instead, leaving room for a `-N` to come.
  const room = AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES - utf8Bytes(tail) - NOTES_GENERATION_ROOM
  return `${fitUtf8(base, room)}${tail}`
}

/** Bytes kept free in a notes image's name for the `-N` a repeat of its frame takes. */
const NOTES_GENERATION_ROOM = 8

const utf8 = new TextEncoder()
function utf8Bytes(text: string): number {
  return utf8.encode(text).byteLength
}

/** Whole characters from the start of `text` within `maxBytes` of UTF-8. */
function fitUtf8(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) {
    return text
  }
  let kept = ''
  let bytes = 0
  for (const character of text) {
    bytes += utf8Bytes(character)
    if (bytes > maxBytes) {
      break
    }
    kept += character
  }
  return kept
}

/** `name`, or the next free `-notes-N` of it when the message already holds an image by that name
 *  (the same frame added twice): `demo-0_01.2s-notes.png`, then `demo-0_01.2s-notes-2.png`. */
export function nativeChatUniqueNotesImageName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) {
    return name
  }
  const marked = /^(.+)-notes(?:-(\d+))?\.png$/.exec(name)
  const base = marked ? `${marked[1]}-notes` : name.replace(/\.png$/i, '')
  const after = marked?.[2] ? Number(marked[2]) + 1 : 2
  // A suffix too big to count on from (a hand-named file, say) starts again from 2.
  const start = Number.isSafeInteger(after + taken.size) ? after : 2
  // One of any `taken.size + 1` names in a row is free, so the search always ends.
  for (let generation = start; generation <= start + taken.size; generation += 1) {
    if (!taken.has(`${base}-${generation}.png`)) {
      return `${base}-${generation}.png`
    }
  }
  return `${base}-${start + taken.size + 1}.png`
}

/** A name as one line: control characters (a newline in a file name, say) become spaces, so a
 *  name can never start a line of its own in the notes text. */
export function nativeChatOneLineName(name: string): string {
  return name.replace(/\p{Cc}+/gu, ' ')
}

/** The file name at the end of a stored path, on any platform. */
export function nativeChatPathFileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/** Output size within the edge limit, keeping the aspect ratio; a tiny image is enlarged, or its
 *  numbers would cover it. */
export function nativeChatNoteImageSize(
  width: number,
  height: number
): {
  width: number
  height: number
} {
  const longest = Math.max(width, height)
  const scale =
    longest < 240
      ? Math.min(8, 256 / longest)
      : Math.min(1, NATIVE_CHAT_NOTE_IMAGE_MAX_EDGE / longest)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}
