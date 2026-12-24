import type { Terminal } from '@xterm/headless'

// Cell layout of the vendored xterm's BufferLine: content, foreground, background.
const CELL_SIZE = 3
const CONTENT_WIDTH_ONE = 1 << 22
const BG_HAS_EXTENDED_ATTRIBUTES = 0x10000000
const FIRST_PRINTABLE_ASCII = 0x20
const LAST_PRINTABLE_ASCII = 0x7e

type PrintHandler = (data: Uint32Array, start: number, end: number) => void

type XtermLine = {
  _data: Uint32Array
  _cacheValid: boolean
  _ensureUnpacked(): void
  getWidth(column: number): number
  hasContent(column: number): number
  setCellFromCodepoint(column: number, code: number, width: number, attributes: unknown): void
}

type XtermInputHandler = {
  print: PrintHandler
  _parser: { precedingJoinState: number; setPrintHandler(handler: PrintHandler): void }
  _unicodeService: { charProperties(codepoint: number, preceding: number): number }
  _charsetService: { charset?: unknown }
  _optionsService: { rawOptions: { screenReaderMode?: boolean } }
  _coreService: { modes: { insertMode: boolean } }
  _bufferService: { cols: number }
  _dirtyRowTracker: { markDirty(row: number): void }
  _curAttrData: { fg: number; bg: number; extended: { urlId: number } }
  _activeBuffer: {
    x: number
    y: number
    ybase: number
    lines: { get(index: number): XtermLine | undefined }
  }
  _stringDecoder: { _interim: number; decode(input: string, target: Uint32Array): number }
}

function isPrintableAscii(code: number): boolean {
  return code >= FIRST_PRINTABLE_ASCII && code <= LAST_PRINTABLE_ASCII
}

function writeAsciiCells(
  cells: Uint32Array,
  column: number,
  codes: Uint32Array,
  start: number,
  end: number,
  fg: number,
  bg: number
): number {
  let cell = column * CELL_SIZE
  let position = start
  for (; position < end; position += 1) {
    const code = codes[position]
    if (!isPrintableAscii(code)) {
      break
    }
    cells[cell] = code | CONTENT_WIDTH_ONE
    cells[cell + 1] = fg
    cells[cell + 2] = bg
    cell += CELL_SIZE
  }
  return position - start
}

/** Returns -1 for input only xterm's own decoder handles: surrogates and byte order marks. */
function decodeWithoutSurrogates(input: string, target: Uint32Array): number {
  const { length } = input
  for (let index = 0; index < length; index += 1) {
    const code = input.charCodeAt(index)
    if ((code >= 0xd800 && code <= 0xdfff) || code === 0xfeff) {
      return -1
    }
    target[index] = code
  }
  return length
}

/** Prints the leading plain-ASCII part of a run; returns where xterm's own handler must take over. */
function printAscii(
  handler: XtermInputHandler,
  printOriginal: PrintHandler,
  data: Uint32Array,
  start: number,
  end: number
): number {
  const { _activeBuffer: buffer, _parser: parser, _unicodeService: unicode } = handler
  const { cols } = handler._bufferService
  const { fg, bg } = handler._curAttrData
  // xterm treats these two only at the start of a run, so splitting one here would change the screen.
  const firstLine = buffer.lines.get(buffer.ybase + buffer.y)
  if (
    !isPrintableAscii(data[start]) ||
    (unicode.charProperties(data[start], parser.precedingJoinState) & 1) !== 0 ||
    (buffer.x > 0 && firstLine?.getWidth(buffer.x - 1) === 2)
  ) {
    return start
  }
  let position = start
  while (position < end && isPrintableAscii(data[position])) {
    const { x } = buffer
    if (x >= cols) {
      printOriginal(data, position, position + 1)
      position += 1
      continue
    }
    const line = buffer.lines.get(buffer.ybase + buffer.y)
    if (!line) {
      return position
    }
    handler._dirtyRowTracker.markDirty(buffer.y)
    line._ensureUnpacked()
    line._cacheValid = false
    const runEnd = Math.min(end, position + cols - x)
    const written = writeAsciiCells(line._data, x, data, position, runEnd, fg, bg)
    position += written
    buffer.x = x + written
    parser.precedingJoinState = unicode.charProperties(
      data[position - 1],
      parser.precedingJoinState
    )
  }
  return position
}

/** xterm clears the right half of a wide character that a run ended on. */
function clearOverwrittenWideTail(handler: XtermInputHandler): void {
  const { _activeBuffer: buffer } = handler
  if (buffer.x >= handler._bufferService.cols) {
    return
  }
  const line = buffer.lines.get(buffer.ybase + buffer.y)
  if (line && line.getWidth(buffer.x) === 0 && !line.hasContent(buffer.x)) {
    line.setCellFromCodepoint(buffer.x, 0, 1, handler._curAttrData)
  }
}

function hasExpectedInternals(
  handler: Partial<XtermInputHandler> | undefined
): handler is XtermInputHandler {
  const line = handler?._activeBuffer?.lines?.get(0)
  return (
    typeof handler?.print === 'function' &&
    typeof handler._parser?.setPrintHandler === 'function' &&
    typeof handler._parser.precedingJoinState === 'number' &&
    typeof handler._unicodeService?.charProperties === 'function' &&
    typeof handler._stringDecoder?.decode === 'function' &&
    typeof handler._stringDecoder._interim === 'number' &&
    typeof handler._dirtyRowTracker?.markDirty === 'function' &&
    typeof handler._coreService?.modes?.insertMode === 'boolean' &&
    typeof handler._curAttrData?.bg === 'number' &&
    typeof handler._curAttrData.extended?.urlId === 'number' &&
    typeof handler._bufferService?.cols === 'number' &&
    handler._charsetService !== undefined &&
    handler._optionsService?.rawOptions !== undefined &&
    line?._data instanceof Uint32Array &&
    line._data.length >= handler._bufferService.cols * CELL_SIZE &&
    typeof line._ensureUnpacked === 'function'
  )
}

/**
 * Writes runs of plain ASCII straight into xterm's cells; everything else stays with xterm.
 * Returns false, changing nothing, if this xterm's internals are not the ones it knows.
 */
export function installAsciiPrintFastPath(terminal: Terminal): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hasExpectedInternals checks every private field before use.
  const core = (terminal as unknown as { _core?: { _inputHandler?: Partial<XtermInputHandler> } })
    ._core
  const handler = core?._inputHandler
  if (!hasExpectedInternals(handler)) {
    return false
  }
  const printOriginal = handler.print.bind(handler)
  handler._parser.setPrintHandler((data, start, end) => {
    if (
      handler._charsetService.charset ||
      handler._optionsService.rawOptions.screenReaderMode ||
      handler._coreService.modes.insertMode ||
      (handler._curAttrData.bg & BG_HAS_EXTENDED_ATTRIBUTES) !== 0 ||
      // Restoring the cursor clears that flag but leaves the link open.
      handler._curAttrData.extended.urlId !== 0
    ) {
      printOriginal(data, start, end)
      return
    }
    const position = printAscii(handler, printOriginal, data, start, end)
    if (position < end) {
      printOriginal(data, position, end)
    } else {
      clearOverwrittenWideTail(handler)
    }
  })
  const decoder = handler._stringDecoder
  const decodeOriginal = decoder.decode.bind(decoder)
  decoder.decode = (input, target) => {
    const length = decoder._interim ? -1 : decodeWithoutSurrogates(input, target)
    return length >= 0 ? length : decodeOriginal(input, target)
  }
  return true
}
