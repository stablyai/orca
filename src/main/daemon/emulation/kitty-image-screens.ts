import type { HeadlessEmulator } from './headless-emulator'
import { isRecord } from '#shared/validation/record'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'

export type ScreenBuffer = {
  x: number
  y: number
  ybase: number
  lines: {
    length: number
    maxLength: number
    isFull: boolean
    get(index: number): object | undefined
    onInsert(listener: (event: { amount: number }) => void): unknown
    onTrim(listener: (amount: number) => void): unknown
  }
}

type ApcStreamHandler = {
  start(): void
  put(data: Uint32Array, start: number, end: number): void
  end(success: boolean): boolean
}

/** xterm's public handler builds its string one character at a time, which stalls on a large image. */
export type ParserWithStreams = HeadlessEmulator['responderParser'] & {
  _core?: {
    rows: number
    buffers?: { normal: ScreenBuffer; alt: ScreenBuffer }
    _inputHandler?: {
      _parser?: { registerApcHandler(id: { final: string }, handler: ApcStreamHandler): void }
    }
  }
}

export type ScreenSource = {
  active(): TerminalBufferKind
  buffer(screen: TerminalBufferKind): ScreenBuffer | undefined
  rows(): number
}

/** A full buffer reuses the line it trims off the top as its new last line; an insert keeps the last line. */
export function onLineRecycled(
  lines: ScreenBuffer['lines'],
  recycled: (line: object | undefined) => void
): void {
  let insertTrims = false
  lines.onInsert(({ amount }) => {
    insertTrims = lines.length + amount > lines.maxLength
  })
  lines.onTrim((amount) => {
    const reused = !insertTrims && amount === 1 && lines.isFull
    insertTrims = false
    if (reused) {
      recycled(lines.get(lines.length - 1))
    }
  })
}

/** One image without its terminal, for a rebuilt emulator, a successor daemon or a restarted app. */
export type SavedKittyImage = {
  control: string
  payload: string
  placements: Record<TerminalBufferKind, string[]>
  /** With the screen row and column each one showed at. */
  cursorPlacements: Record<TerminalBufferKind, string[]>
  /** Its last chunks had not arrived. */
  unfinished?: boolean
}

/** Stands in for the lines of a suspended emulator, whose screen cannot change. */
export function frozenScreen(rows: number): ScreenSource {
  const buffer = (): ScreenBuffer => {
    const lines = Array.from({ length: rows }, () => ({}))
    return {
      x: 0,
      y: 0,
      ybase: 0,
      lines: {
        length: rows,
        maxLength: rows,
        isFull: false,
        get: (index) => lines[index],
        onInsert: () => {},
        onTrim: () => {}
      }
    }
  }
  const buffers = { normal: buffer(), alternate: buffer() }
  return { active: () => 'normal', buffer: (screen) => buffers[screen], rows: () => rows }
}

function isScreenStrings(value: unknown): value is Record<TerminalBufferKind, string[]> {
  return (
    isRecord(value) &&
    [value.normal, value.alternate].every(
      (list) => Array.isArray(list) && list.every((item) => typeof item === 'string')
    )
  )
}

/** Older daemons send none, and a malformed entry must not cost the rest of the session. */
export function parseSavedKittyImages(value: unknown): SavedKittyImage[] {
  return Array.isArray(value)
    ? value.filter(
        (image): image is SavedKittyImage =>
          isRecord(image) &&
          typeof image.control === 'string' &&
          typeof image.payload === 'string' &&
          isScreenStrings(image.placements) &&
          isScreenStrings(image.cursorPlacements)
      )
    : []
}
