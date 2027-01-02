import type { IParser, IUnicodeHandling } from '@xterm/xterm'
import type { XtermUnicodeServiceCore } from '../../../../src/shared/terminal/appearance/terminal-unicode-provider'

// Describe only xterm members the document consumes; native globals and embedded imports satisfy the same seam.

export type TerminalOscLinkService = { getLinkData?: (id: number) => { uri?: string } | undefined }

type BufferMargins = {
  scrollTop: number
  scrollBottom: number
  x: number
  savedX: number
  tabs: Record<number, boolean | undefined>
}

type TerminalRowChange = { index: number; amount: number }

// The arguments are xterm's own; only the cell width and the measured text widths are read here.
export type TerminalDocumentRowFactory = {
  createRow: (
    ...args: [
      ...line: [unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown],
      cellWidth: number,
      widthCache: {
        clear: () => void
        get: (text: string, bold: boolean, italic: boolean) => number
      },
      ...rest: unknown[]
    ]
  ) => HTMLSpanElement[]
}

export type TerminalDocumentCore = XtermUnicodeServiceCore & {
  unicodeService?: { getStringCellWidth?: (text: string) => number }
  _renderService?: {
    dimensions?: { css: { cell: { height: number; width: number } } }
    refreshRows?: (start: number, end: number, sync: boolean) => void
    _renderer?: { value?: { _rowFactory?: TerminalDocumentRowFactory } }
  }
  _bufferService?: { scrollLines: (rows: number) => void }
  _writeBuffer?: { flushSyncAttempt?: () => void; _pendingData?: number }
  buffers?: {
    normal?: BufferMargins
    alt?: BufferMargins
    active: {
      lines: {
        onTrim: (listener: (count: number) => void) => TerminalDocumentDisposable
        onInsert: (listener: (rows: TerminalRowChange) => void) => TerminalDocumentDisposable
        onDelete: (listener: (rows: TerminalRowChange) => void) => TerminalDocumentDisposable
      }
    }
    onBufferActivate: (listener: () => void) => TerminalDocumentDisposable
  }
  _oscLinkService?: TerminalOscLinkService
  _inputHandler?: { _oscLinkService?: TerminalOscLinkService; getAttrData?: () => { fg: number } }
  coreService?: {
    decPrivateModes?: {
      cursorStyle?: 'block' | 'underline' | 'bar'
    }
  }
  _coreBrowserService?: {
    isFocused?: boolean
  }
  _themeService?: {
    colors?: {
      foreground?: { css?: string }
      background?: { css?: string }
      cursor?: { css?: string }
      cursorAccent?: { css?: string }
      ansi?: readonly ({ css?: string } | undefined)[]
    }
  }
}

export type LegacyLink = {
  uri: string
  label: string
  width: number
  startCol: number
}

type LegacyLinkCell = {
  legacyLink: LegacyLink
  offset: number
  next?: LegacyLinkCell
}

type TerminalCellExtended = {
  urlId?: number
  urlData?: { uri: string }
  clone?: () => TerminalCellExtended
  payload?: LegacyLinkCell
}

// xterm attribute getters return numbers, so consumers test truthiness rather than boolean equality.
export type TerminalDocumentCell = {
  getChars?: () => string
  getWidth?: () => number
  isFgDefault?: () => boolean
  isFgRGB?: () => boolean
  isFgPalette?: () => boolean
  getFgColor?: () => number
  isBgDefault: () => boolean
  isBgRGB?: () => boolean
  isBgPalette?: () => boolean
  getBgColor?: () => number
  extended?: TerminalCellExtended
  updateExtended?: () => void
  isInverse: () => number
  isInvisible?: () => number
  isBold?: () => number
  isItalic?: () => number
  isDim?: () => number
  isUnderline?: () => number
  getUnderlineStyle?: () => number
  isStrikethrough?: () => number
  isOverline?: () => number
}

export type TerminalDocumentLine = {
  readonly length: number
  readonly isWrapped: boolean
  translateToString: (trimRight: boolean, startColumn?: number, endColumn?: number) => string
  getCell?: (x: number, cell?: TerminalDocumentCell) => TerminalDocumentCell | undefined
  setCell?: (x: number, cell: TerminalDocumentCell) => void
}

export type TerminalDocumentBuffer = {
  readonly length: number
  readonly viewportY: number
  readonly baseY: number
  readonly cursorX?: number
  readonly cursorY: number
  readonly type: string
  getNullCell?: () => TerminalDocumentCell
  getLine: (index: number) => TerminalDocumentLine | undefined
}

export type TerminalDocumentTheme = Record<string, string>

type TerminalDocumentTerminalOptions = {
  theme: TerminalDocumentTheme
  minimumContrastRatio: number
  fontSize: number
  fontFamily: string
  fontWeight: string
  fontWeightBold: string
  drawBoldTextInBrightColors?: boolean
  cursorStyle?: 'block' | 'underline' | 'bar'
  cursorInactiveStyle?: 'outline' | 'block' | 'bar' | 'underline' | 'none'
  cursorWidth?: number
  lineHeight: number
  scrollback: number
}

export type TerminalDocumentTerminal = {
  readonly cols: number
  readonly rows: number
  readonly buffer: { readonly active: TerminalDocumentBuffer; readonly normal?: { length: number } }
  options: TerminalDocumentTerminalOptions
  write: (data: string, callback?: () => void) => void
  open: (element: HTMLElement) => void
  clear: () => void
  reset: () => void
  selectAll: () => void
  getSelection?: () => string
  select: (col: number, row: number, length: number) => void
  clearSelection: () => void
  readonly unicode: IUnicodeHandling
  attachCustomKeyEventHandler: (handler: () => boolean) => void
  onData: (listener: (data: string) => void) => TerminalDocumentDisposable
  readonly parser?: Pick<
    IParser,
    'registerOscHandler' | 'registerCsiHandler' | 'registerEscHandler'
  >
  readonly textarea?: {
    readOnly: boolean
    tabIndex: number
    setAttribute: (name: string, value: string) => void
    addEventListener?: (type: string, listener: () => void) => void
    removeEventListener?: (type: string, listener: () => void) => void
    ownerDocument?: { defaultView?: Window | null } | null
  }
  readonly element?: HTMLElement
  readonly _core?: TerminalDocumentCore
  readonly modes?: {
    bracketedPasteMode?: boolean
    mouseTrackingMode?: string
    applicationCursorKeysMode?: boolean
    showCursor?: boolean
    synchronizedOutputMode?: boolean
  }
  onScroll?: (listener: () => void) => TerminalDocumentDisposable
  onWriteParsed?: (listener: () => void) => TerminalDocumentDisposable
  onRender?: (listener: () => void) => TerminalDocumentDisposable
  resize: (cols: number, rows: number) => void
  refresh: (start: number, end: number) => void
  dispose: () => void
  loadAddon: (addon: TerminalDocumentWebglAddon) => void
  scrollToBottom: () => void
  scrollLines: (amount: number) => void
}

export type TerminalDocumentDisposable = { dispose?: () => void }

export type TerminalDocumentWebglAddon = {
  onContextLoss?: (listener: () => void) => void
  clearTextureAtlas?: () => void
  dispose: () => void
}
