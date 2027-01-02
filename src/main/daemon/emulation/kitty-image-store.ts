import { controlFor, PLACEMENT_KEYS, type KittyCommand } from './kitty-image-commands'
import { onLineRecycled, type ScreenBuffer, type ScreenSource } from './kitty-image-screens'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'

const MAX_TERMINAL_CHARS = 8 * 1024 * 1024
const MAX_TOTAL_CHARS = 32 * 1024 * 1024
/** The image addon's own cap, so nothing is kept that a rebuilt view would refuse. */
export const MAX_TERMINAL_IMAGES = 256

type ScreenPlacements = Record<TerminalBufferKind, Map<string, string>>

/** An image drawn at the cursor. It follows its line object, as the addon's rows do. */
type CursorPlacement = { control: string; id: string; line: object; column: number; rows: number }

export type RetainedImage = {
  command: KittyCommand
  payload: string
  /** The addon keeps placements per screen, so a rebuilt screen gets back only its own. */
  placements: ScreenPlacements
  cursorPlacements: Record<TerminalBufferKind, CursorPlacement[]>
  /** Set while the bytes are only a path; the pane's own read supplies them. */
  unreadFile?: string
  owner: KittyImageStore
  /** False for one a rebuilt view cannot place; tracked only because it replaces its id. */
  replayable: boolean
}

/** Every terminal's images, oldest first, so one process-wide limit covers them all. */
const oldestFirst = new Set<RetainedImage>()
let totalChars = 0

/** Images and where each screen shows them, within limits every terminal shares. */
export abstract class KittyImageStore {
  protected readonly images = new Map<string, RetainedImage>()
  protected pending: RetainedImage | null = null
  private chars = 0
  private readonly watchedLines = new WeakSet<object>()

  protected constructor(protected screens: ScreenSource) {}

  /** Keeps each cursor image on its row. Snapshot marks and an unfinished upload come along. */
  protected moveTo(screens: ScreenSource): void {
    const rows = {
      normal: this.screenRowsByLine('normal'),
      alternate: this.screenRowsByLine('alternate')
    }
    this.screens = screens
    for (const image of this.images.values()) {
      for (const screen of ['normal', 'alternate'] as const) {
        image.cursorPlacements[screen] = image.cursorPlacements[screen].flatMap((placement) => {
          const line = this.lineAt(screen, rows[screen].get(placement.line))
          return line ? { ...placement, line } : []
        })
      }
    }
  }

  protected shownCursorPlacements(
    image: RetainedImage,
    screen: TerminalBufferKind,
    rowByLine: ReadonlyMap<object, number>
  ): string[] {
    return image.cursorPlacements[screen].flatMap(({ control, line, column }) => {
      const row = rowByLine.get(line)
      return row === undefined ? [] : [`C=1,R=${row + 1},L=${column + 1},q=2,${control}`]
    })
  }

  dispose(): void {
    this.release(this.pending)
    for (const image of this.images.values()) {
      this.release(image)
    }
  }

  protected release(image: RetainedImage | null): void {
    if (!image || !oldestFirst.delete(image)) {
      return
    }
    totalChars -= image.payload.length
    this.chars -= image.payload.length
    if (this.pending === image) {
      this.pending = null
    }
    const id = image.command.get('i') ?? ''
    if (this.images.get(id) === image) {
      this.images.delete(id)
    }
  }

  protected newImage(command: KittyCommand, replayable: boolean): RetainedImage {
    const image: RetainedImage = {
      command,
      payload: '',
      placements: { normal: new Map(), alternate: new Map() },
      cursorPlacements: { normal: [], alternate: [] },
      owner: this,
      replayable
    }
    oldestFirst.add(image)
    return image
  }

  protected placeAt(
    image: RetainedImage,
    screen: TerminalBufferKind,
    command: KittyCommand,
    { row, column }: { row: number; column: number }
  ): void {
    const line = this.lineAt(screen, row)
    if (!line) {
      return
    }
    const id = command.get('p') ?? '0'
    const control = controlFor(command, PLACEMENT_KEYS)
    image.cursorPlacements[screen] = [
      ...image.cursorPlacements[screen].filter(
        (old) => (id === '0' || old.id !== id) && (old.line !== line || old.column !== column)
      ),
      { control, id, line, column, rows: Number(command.get('r') ?? 1) }
    ].slice(-MAX_TERMINAL_IMAGES)
  }

  /** A line to hold a cursor image, watched from now on. */
  private lineAt(screen: TerminalBufferKind, row: number | undefined): object | undefined {
    const buffer = this.screens.buffer(screen)
    const line = row === undefined ? undefined : buffer?.lines.get(buffer.ybase + row)
    if (buffer && line) {
      this.watchRecycledLines(buffer.lines, screen)
    }
    return line
  }

  private watchRecycledLines(lines: ScreenBuffer['lines'], screen: TerminalBufferKind): void {
    if (!this.watchedLines.has(lines)) {
      this.watchedLines.add(lines)
      onLineRecycled(lines, (reused) =>
        this.dropCursorPlacements(screen, ({ line }) => line === reused)
      )
    }
  }

  protected screenRowsByLine(screen: TerminalBufferKind): Map<object, number> {
    const rowByLine = new Map<object, number>()
    const buffer = this.screens.buffer(screen)
    for (let row = 0; buffer && row < this.screens.rows(); row++) {
      const line = buffer.lines.get(buffer.ybase + row)
      if (line) {
        rowByLine.set(line, row)
      }
    }
    return rowByLine
  }

  protected dropCursorPlacements(
    screen: TerminalBufferKind,
    drops: (placement: CursorPlacement) => boolean
  ): void {
    for (const image of this.images.values()) {
      const placements = image.cursorPlacements[screen]
      if (placements.length > 0) {
        image.cursorPlacements[screen] = placements.filter((placement) => !drops(placement))
      }
    }
  }

  protected clearPlacements(image: RetainedImage, screen: TerminalBufferKind): void {
    image.placements[screen].clear()
    image.cursorPlacements[screen] = []
  }

  protected releaseUnplaced(images: Iterable<RetainedImage>): void {
    for (const image of images) {
      const { placements, cursorPlacements } = image
      if (
        placements.normal.size + placements.alternate.size === 0 &&
        cursorPlacements.normal.length + cursorPlacements.alternate.length === 0
      ) {
        this.release(image)
      }
    }
  }

  protected setPayload(image: RetainedImage, payload: string): void {
    const added = payload.length - image.payload.length
    image.payload = payload
    totalChars += added
    this.chars += added
    for (const oldest of this.images.values()) {
      if (this.chars <= MAX_TERMINAL_CHARS) {
        break
      }
      this.release(oldest)
    }
    // Still too large means this image alone passes the limit.
    if (this.chars > MAX_TERMINAL_CHARS) {
      this.release(image)
    }
    for (const oldest of oldestFirst) {
      if (totalChars <= MAX_TOTAL_CHARS) {
        break
      }
      oldest.owner.release(oldest)
    }
  }
}
