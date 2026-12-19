import { nativeChatNotesText, type NativeChatMediaNote } from '../native-chat-media-notes'

function withPosition(note: NativeChatMediaNote): NativeChatMediaNote {
  const { mark } = note
  const point = (x: number, y: number): string =>
    `(${Math.round(x * 100)}%, ${Math.round(y * 100)}%)`
  const start = point(mark.x, mark.y)
  const position =
    mark.kind === 'pin'
      ? `pin at ${start}`
      : `box from ${start} to ${point(mark.x + mark.width, mark.y + mark.height)}`
  return { ...note, text: `[${position}] ${note.text}` }
}

export function videoNotesText(filePath: string, notes: readonly NativeChatMediaNote[]): string {
  // A later save may add another mark within the same second.
  const digits = notes.some((note) => !Number.isInteger(note.time)) ? 3 : 0
  return notes.length ? nativeChatNotesText(filePath, notes.map(withPosition), null, digits) : ''
}
