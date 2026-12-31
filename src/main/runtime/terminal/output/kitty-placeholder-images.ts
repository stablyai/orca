import type { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import type {
  TerminalKittyFileRequest,
  TerminalKittyFileResult
} from '#shared/terminal/images/terminal-kitty-file'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import { INLINE_IMAGE_STORAGE_LIMIT_MB } from '#shared/terminal/images/terminal-inline-images-settings'

const MAX_TERMINAL_CHARS = 8 * 1024 * 1024
const MAX_TOTAL_CHARS = 32 * 1024 * 1024
/** The image addon's own caps, so nothing is kept that a rebuilt view would refuse. */
const MAX_TERMINAL_IMAGES = 256
const MAX_REPLAY_PIXELS = (INLINE_IMAGE_STORAGE_LIMIT_MB * 1_000_000) / 4
const MAX_CONTROL_CHARS = 512
/** Whole base64 groups, small enough that xterm can yield between writes. */
const REPLAY_PAYLOAD_CHARS = 64 * 1024

const TRANSMISSION_KEYS = ['i', 'f', 's', 'v', 'o'] as const
const PLACEMENT_KEYS = ['i', 'p', 'x', 'y', 'w', 'h', 'c', 'r', 'z'] as const

const SEMICOLON = 0x3b

/** xterm's public handler builds its string one character at a time, which stalls on a large image. */
type ParserWithStreams = HeadlessEmulator['responderParser'] & {
  _core?: {
    _inputHandler?: {
      _parser?: { registerApcHandler(id: { final: string }, handler: KittyPlaceholderImages): void }
    }
  }
}

type KittyCommand = ReadonlyMap<string, string>

type ScreenPlacements = Record<TerminalBufferKind, Map<string, string>>

type RetainedImage = {
  command: KittyCommand
  payload: string
  /** The addon keeps placements per screen, so a rebuilt screen gets back only its own. */
  placements: ScreenPlacements
  /** Set while the bytes are only a path; the pane's own read supplies them. */
  unreadFile?: string
  owner: KittyPlaceholderImages
  /** False for one no placeholder cell can name; tracked only because it replaces its id. */
  replayable: boolean
}

/** Every terminal's images, oldest first, so one process-wide limit covers them all. */
const oldestFirst = new Set<RetainedImage>()
let totalChars = 0

function asciiText(data: Uint32Array, start: number, end: number): string {
  return Buffer.from(data.subarray(start, end)).toString('latin1')
}

function parseCommand(control: string): KittyCommand {
  const command = new Map<string, string>()
  for (const field of control.split(',')) {
    const [, key, value] = /^([a-zA-Z])=(-?\d{1,10}|[a-zA-Z])$/.exec(field) ?? []
    if (key && value) {
      command.set(key, value)
    }
  }
  return command
}

function controlFor(command: KittyCommand, keys: readonly string[]): string {
  return keys.flatMap((key) => (command.has(key) ? [`${key}=${command.get(key)}`] : [])).join(',')
}

function fileKey(path: string, offset: number, length: number | undefined): string {
  return JSON.stringify([path, offset, length ?? null])
}

/** Pixels the addon keeps for one placement, which holds only its source rectangle. */
function placedPixels(image: RetainedImage, placement: KittyCommand): number {
  const number = (command: KittyCommand, key: string): number => Number(command.get(key) ?? 0)
  let width = number(image.command, 's')
  let height = number(image.command, 'v')
  if (image.command.get('f') === '100') {
    const header = Buffer.from(image.payload.slice(0, 32), 'base64')
    if (image.command.get('o') === 'z' || header.length < 24) {
      return MAX_REPLAY_PIXELS
    }
    width = header.readUInt32BE(16)
    height = header.readUInt32BE(20)
  }
  const placedWidth = Math.min(number(placement, 'w') || width, width - number(placement, 'x'))
  const placedHeight = Math.min(number(placement, 'h') || height, height - number(placement, 'y'))
  return Math.max(0, placedWidth) * Math.max(0, placedHeight)
}

/**
 * The Kitty images a terminal's placeholder cells refer to. Text snapshots carry the cells but not
 * the pixels, so a rebuilt view needs these back. Memory only: snapshots reach disk, these never do.
 */
export class KittyPlaceholderImages {
  private readonly images = new Map<string, RetainedImage>()
  private pending: RetainedImage | null = null
  private chars = 0

  private control = ''
  /** The image whose payload is arriving; undefined while the control data still is. */
  private receiving: RetainedImage | null | undefined

  private readonly activeScreen: () => TerminalBufferKind

  constructor(emulator: Pick<HeadlessEmulator, 'responderParser' | 'isAlternateScreen'>) {
    this.activeScreen = () => (emulator.isAlternateScreen ? 'alternate' : 'normal')
    const parser: ParserWithStreams = emulator.responderParser
    parser._core?._inputHandler?._parser?.registerApcHandler({ final: 'G' }, this)
    const reset = (): boolean => {
      this.dispose()
      return false
    }
    parser.registerEscHandler({ final: 'c' }, reset)
    parser.registerCsiHandler({ intermediates: '!', final: 'p' }, reset)
    parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
      if (params.some((mode) => mode === 47 || mode === 1047 || mode === 1049)) {
        this.images.forEach((image) => image.placements.alternate.clear())
      }
      return false
    })
  }

  start(): void {
    this.control = ''
    this.receiving = undefined
  }

  put(data: Uint32Array, start: number, end: number): void {
    let payloadStart = start
    if (this.receiving === undefined) {
      const separator = data.subarray(start, end).indexOf(SEMICOLON)
      const controlEnd = separator === -1 ? end : start + separator
      if (this.control.length + controlEnd - start > MAX_CONTROL_CHARS) {
        this.control = ''
        this.receiving = null
      } else {
        this.control += asciiText(data, start, controlEnd)
      }
      if (separator === -1 || this.receiving === null) {
        return
      }
      this.receiving = this.receiverFor(parseCommand(this.control))
      payloadStart = controlEnd + 1
    }
    const image = this.receiving
    if (image?.replayable && this.pending === image) {
      this.setPayload(image, image.payload + asciiText(data, payloadStart, end))
    }
  }

  end(success: boolean): boolean {
    if (this.control.length > 0 && success) {
      this.finish(parseCommand(this.control))
    } else if (this.receiving) {
      this.release(this.receiving)
    }
    return false
  }

  /** Keeps the bytes the pane was shown, because the file may change or go before a replay. */
  fileRead(request: TerminalKittyFileRequest, result: TerminalKittyFileResult): void {
    const key = fileKey(request.path, request.offset ?? 0, request.length)
    // Newest first: an older one with this path was printed while no pane was reading.
    const image = [...this.images.values()].toReversed().find((entry) => entry.unreadFile === key)
    if (image) {
      delete image.unreadFile
      this.setPayload(image, result.base64)
    }
  }

  /**
   * Commands that rebuild one screen's named images, without replies: the newest the addon has room for.
   * `ids` are the low 24 bits, all a cell's colour holds; a diacritic carries the rest.
   */
  replayCommands(ids: ReadonlySet<number>, screen: TerminalBufferKind): string[] {
    let freePixels = MAX_REPLAY_PIXELS
    const newestFirst = [...this.images.values()].toReversed().flatMap((image) => {
      if (!ids.has(Number(image.command.get('i')) & 0xffffff) || image.unreadFile !== undefined) {
        return []
      }
      const placements = [...image.placements[screen].values()].filter((placement) => {
        const pixels = placedPixels(image, parseCommand(placement))
        const fits = pixels <= freePixels
        freePixels -= fits ? pixels : 0
        return fits
      })
      if (placements.length === 0) {
        return []
      }
      const { payload } = image
      const commands: string[] = []
      for (let start = 0; start < payload.length; start += REPLAY_PAYLOAD_CHARS) {
        const end = start + REPLAY_PAYLOAD_CHARS
        const control = start === 0 ? `a=t,${controlFor(image.command, TRANSMISSION_KEYS)},` : ''
        commands.push(
          `\x1b_G${control}q=2,m=${end < payload.length ? 1 : 0};${payload.slice(start, end)}\x1b\\`
        )
      }
      for (const placement of placements) {
        commands.push(`\x1b_Ga=p,U=1,q=2,${placement}\x1b\\`)
      }
      return [commands]
    })
    // The addon evicts in arrival order, so the newest must arrive last.
    return newestFirst.toReversed().flat()
  }

  dispose(): void {
    this.release(this.pending)
    for (const image of this.images.values()) {
      this.release(image)
    }
  }

  private release(image: RetainedImage | null): void {
    if (!image || !oldestFirst.delete(image)) {
      return
    }
    totalChars -= image.payload.length
    this.chars -= image.payload.length
    if (this.pending === image) {
      this.pending = null
    }
    // It outlives its command, so it would keep a released image's bytes reachable.
    if (this.receiving === image) {
      this.receiving = null
    }
    const id = image.command.get('i') ?? ''
    if (this.images.get(id) === image) {
      this.images.delete(id)
    }
  }

  private receiverFor(command: KittyCommand): RetainedImage | null {
    const action = command.get('a')
    const id = command.get('i')
    if (this.pending && !action && (!id || id === this.pending.command.get('i'))) {
      return this.pending
    }
    if (action && action !== 't' && action !== 'T') {
      return null
    }
    this.release(this.pending)
    const image: RetainedImage = {
      command,
      payload: '',
      placements: { normal: new Map(), alternate: new Map() },
      owner: this,
      replayable:
        id !== undefined &&
        (action !== 'T' || command.get('U') === '1') &&
        /^[df]$/.test(command.get('t') ?? 'd')
    }
    oldestFirst.add(image)
    this.pending = image
    return image
  }

  private finish(command: KittyCommand): void {
    const image = this.receiving
    if (image) {
      if (this.pending === image && command.get('m') !== '1') {
        this.pending = null
        this.complete(image)
      }
    } else if (command.get('a') === 'd') {
      this.delete(command)
    } else if (command.get('a') === 'p' && command.get('U') === '1') {
      const placed = this.images.get(command.get('i') ?? '')
      if (placed) {
        this.place(placed, command)
      }
    }
  }

  private complete(image: RetainedImage): void {
    const { command } = image
    const id = command.get('i') ?? ''
    const previous = this.images.get(id)
    if (previous) {
      // A new upload replaces only the placements of the screen it arrives on.
      const otherScreen = this.activeScreen() === 'normal' ? 'alternate' : 'normal'
      image.placements[otherScreen] = previous.placements[otherScreen]
      this.release(previous)
    }
    if (!image.replayable) {
      this.release(image)
      return
    }
    if (command.get('t') === 'f') {
      const length = command.get('S')
      const path = Buffer.from(image.payload, 'base64').toString('utf8')
      image.unreadFile = fileKey(path, Number(command.get('O') ?? 0), length ? +length : undefined)
      this.setPayload(image, '')
    }
    this.images.set(id, image)
    const [oldest] = this.images.values()
    if (oldest && this.images.size > MAX_TERMINAL_IMAGES) {
      this.release(oldest)
    }
    if (command.get('a') === 'T') {
      this.place(image, command)
    }
  }

  private place(image: RetainedImage, command: KittyCommand): void {
    const placements = image.placements[this.activeScreen()]
    if (placements.size < MAX_TERMINAL_IMAGES) {
      placements.set(command.get('p') ?? '0', controlFor(command, PLACEMENT_KEYS))
    }
  }

  private delete(command: KittyCommand): void {
    this.release(this.pending)
    const selector = command.get('d') ?? 'a'
    if (selector === 'A') {
      // Virtual placements are not on screen, so only images without one go.
      this.releaseUnplaced(this.images.values())
      return
    }
    const image = this.images.get(command.get('i') ?? '')
    if (!image || selector.toLowerCase() !== 'i') {
      return
    }
    const placement = command.get('p')
    if (placement === undefined) {
      image.placements[this.activeScreen()].clear()
    } else {
      image.placements[this.activeScreen()].delete(placement)
    }
    if (selector === 'I') {
      this.releaseUnplaced([image])
    }
  }

  private releaseUnplaced(images: Iterable<RetainedImage>): void {
    for (const image of images) {
      if (image.placements.normal.size + image.placements.alternate.size === 0) {
        this.release(image)
      }
    }
  }

  private setPayload(image: RetainedImage, payload: string): void {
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
