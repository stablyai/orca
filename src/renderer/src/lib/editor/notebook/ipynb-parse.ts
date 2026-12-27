import { terminalDisplayWidth } from '#shared/terminal/display-width/terminal-display-width'
import { parseJsonWithoutByteOrderMark } from '../../../../../shared/text/byte-order-mark'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

export type IpynbCellKind = 'code' | 'markdown' | 'raw'

export type IpynbOutput =
  | { kind: 'stream'; name: string; text: string }
  | { kind: 'error'; name: string; message: string; traceback: string }
  | { kind: 'display'; outputType: string; executionCount: number | null; items: IpynbOutputItem[] }

export type IpynbOutputItem = {
  mime: string
  value: unknown
  /** CSS pixels the output's metadata asks an image to draw at, e.g. half the pixels of a 2x figure. */
  width?: number
  height?: number
  /** The background a transparent image was drawn for: `light` has dark text. */
  needsBackground?: 'light' | 'dark'
}

export type IpynbCell = {
  id: string | null
  kind: IpynbCellKind
  language: string
  source: string
  executionCount: number | null
  outputs: IpynbOutput[]
  editable: boolean
  deletable: boolean
  /** Images a markdown cell references as `attachment:<name>`, keyed by name. */
  attachments?: Record<string, unknown>
}

export type ParsedIpynb = {
  /** Mutations splice into this validated source using the raw index of each visible cell. */
  readonly sourceText: string
  readonly visibleIndices: readonly number[]
  readonly nbformatMinor: number
  language: string
  cells: IpynbCell[]
}

const DISPLAY_MIME_ORDER = [
  'text/html',
  'image/png',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/jpeg',
  'image/jpg',
  'image/svg+xml',
  'application/json',
  'text/markdown',
  'text/plain'
] as const

// Why: kernels such as xeus-cling report their C++ standard in the name (C++11, C++17).
const CPP_KERNEL_LANGUAGE = /^c\+\+\d*$/
// Why: the bash kernel reports `bash` and VS Code tags shell cells `shellscript`; Monaco's id is `shell`.
const SHELL_KERNEL_LANGUAGES = new Set(['bash', 'sh', 'zsh', 'shellscript'])

// oxlint-disable-next-line no-control-regex -- matches the backspace byte spinners step back with.
const BACKSPACED_LINE_PATTERN = /(?<![^\n])[^\n\x08]*\x08[^\n]*/g
// Backspaces, whole escape sequences, and the text between them.
const BACKSPACED_TOKEN_PATTERN =
  // oxlint-disable-next-line no-control-regex -- matches the control bytes that take no column.
  /\x08+|\x1b(?:\][^\x07\x08\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])|[^\x08\r\x1b]+/g
// oxlint-disable-next-line no-control-regex -- matches the bytes that end a line's leading plain text.
const LEADING_TEXT_END_PATTERN = /[\x08\x1b]/
// oxlint-disable-next-line no-control-regex -- matches the ESC byte of a color sequence.
const COLOR_RESET_PATTERN = /^\x1b\[0*[;m]/

function switchColor(from: string, to: string): string {
  if (to.startsWith(from)) {
    return to.slice(from.length)
  }
  return COLOR_RESET_PATTERN.test(to) ? to : `\u001b[0m${to}`
}

/** As in a terminal, a backspace only moves the cursor and later text overwrites what is there. */
function overwriteBackspacedText(line: string): string {
  // Why: text no backspace can reach (each crosses at most one emoji, two code units) is copied whole.
  const plainEnd = line.search(LEADING_TEXT_END_PATTERN) - 2 * (line.split('\b').length - 1)
  const splitsEmoji = /[\udc00-\udfff]/.test(line.charAt(plainEnd))
  const untouched = Math.max(0, splitsEmoji ? plainEnd - 1 : plainEnd)
  const columns: string[] = []
  const colors: string[] = []
  let cursor = 0
  let color = ''
  for (const token of line.slice(untouched).match(BACKSPACED_TOKEN_PATTERN) ?? []) {
    if (token.startsWith('\b')) {
      cursor = Math.max(0, cursor - token.length)
    } else if (token === '\u001b[K' || token === '\u001b[0K') {
      columns.length = cursor
    } else if (token.startsWith('\u001b')) {
      if (token.endsWith('m') && token.length <= 64) {
        // Why: colors are written again at each change, so uncapped ones cost quadratic time and space.
        color = COLOR_RESET_PATTERN.test(token) || color.length > 64 ? token : color + token
      }
    } else {
      // A wide character takes two columns, the second one empty; spinners step back over it by one or two.
      if (columns[cursor] === '') {
        cursor -= 1
      }
      for (const char of token) {
        colors[cursor] = color
        columns[cursor++] = char
        if (char > '\u10ff' && terminalDisplayWidth(char) === 2) {
          colors[cursor] = color
          columns[cursor++] = ''
        }
      }
      if (columns[cursor] === '') {
        columns[cursor] = ' '
      }
    }
  }
  let shown = ''
  for (let i = 0; i < columns.length; i += 1) {
    if (colors[i] !== shown) {
      columns[i] = switchColor(shown, colors[i]) + columns[i]
      shown = colors[i]
    }
  }
  return line.slice(0, untouched) + columns.join('') + switchColor(shown, color)
}

/** Applies terminal-style `\r` rewrites (progress bars), keeping a trailing `\r` for the next chunk. */
export function collapseCarriageReturns(text: string): string {
  if (!text.includes('\r')) {
    return text
  }
  // Why: the lookbehinds keep both passes linear; `^` with `m` would also restart after every U+2028/U+2029.
  return text.replace(/(?<!\r)\r+\n/g, '\n').replace(/(?<![^\n])[^\n]*\r(?=[^\r\n])/g, '')
}

export function isVisibleIpynbCell(
  value: unknown
): value is Record<string, unknown> & { cell_type: IpynbCellKind } {
  return (
    isPlainRecord(value) &&
    (value.cell_type === 'markdown' || value.cell_type === 'raw' || value.cell_type === 'code')
  )
}

function concatIpynbMultilineString(value: unknown, mode: 'text' | 'traceback' = 'text'): string {
  if (Array.isArray(value)) {
    let result = ''
    for (let i = 0; i < value.length; i += 1) {
      const item = String(value[i] ?? '')
      result += item
      if (mode === 'traceback' && i < value.length - 1 && !item.endsWith('\n')) {
        result += '\n'
      }
    }
    return result.replace(/\r\n/g, '\n')
  }
  return String(value ?? '').replace(/\r\n/g, '\n')
}

export function translateKernelLanguageToMonaco(language: string | null | undefined): string {
  const normalized = (language ?? 'python').toLowerCase()
  if (normalized.length === 2 && normalized.endsWith('#')) {
    return `${normalized.slice(0, 1)}sharp`
  }
  if (CPP_KERNEL_LANGUAGE.test(normalized)) {
    return 'cpp'
  }
  if (SHELL_KERNEL_LANGUAGES.has(normalized)) {
    return 'shell'
  }
  return normalized
}

function getPreferredLanguage(content: Record<string, unknown>): string {
  const metadata = isPlainRecord(content.metadata) ? content.metadata : {}
  const languageInfo = isPlainRecord(metadata.language_info) ? metadata.language_info : {}
  const kernelSpec = isPlainRecord(metadata.kernelspec) ? metadata.kernelspec : {}
  const language =
    typeof languageInfo.name === 'string'
      ? languageInfo.name
      : typeof kernelSpec.language === 'string'
        ? kernelSpec.language
        : 'python'
  return translateKernelLanguageToMonaco(language)
}

function getCellLanguage(cell: Record<string, unknown>, fallback: string): string {
  const metadata = isPlainRecord(cell.metadata) ? cell.metadata : {}
  const vscode = isPlainRecord(metadata.vscode) ? metadata.vscode : {}
  return typeof vscode.languageId === 'string'
    ? translateKernelLanguageToMonaco(vscode.languageId)
    : fallback
}

function imageDisplaySize(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function parseDisplayItems(data: unknown, metadata: unknown): IpynbOutputItem[] {
  if (!isPlainRecord(data)) {
    return []
  }
  const background = isPlainRecord(metadata) ? metadata.needs_background : undefined
  const needsBackground = background === 'light' || background === 'dark' ? background : undefined
  return Object.entries(data)
    .map(([mime, value]): IpynbOutputItem => {
      const size = isPlainRecord(metadata) && mime.startsWith('image/') ? metadata[mime] : null
      return isPlainRecord(size)
        ? {
            mime,
            value,
            needsBackground,
            width: imageDisplaySize(size.width),
            height: imageDisplaySize(size.height)
          }
        : { mime, value, needsBackground }
    })
    .sort((a, b) => {
      const aIndex = DISPLAY_MIME_ORDER.indexOf(a.mime as (typeof DISPLAY_MIME_ORDER)[number])
      const bIndex = DISPLAY_MIME_ORDER.indexOf(b.mime as (typeof DISPLAY_MIME_ORDER)[number])
      return (aIndex === -1 ? 100 : aIndex) - (bIndex === -1 ? 100 : bIndex)
    })
}

export function parseIpynbOutput(rawOutput: unknown): IpynbOutput | null {
  if (!isPlainRecord(rawOutput) || typeof rawOutput.output_type !== 'string') {
    return null
  }

  if (rawOutput.output_type === 'stream') {
    const text = collapseCarriageReturns(concatIpynbMultilineString(rawOutput.text))
    return {
      kind: 'stream',
      name: typeof rawOutput.name === 'string' ? rawOutput.name : 'stdout',
      // Saved text keeps its backspaces; only what is drawn applies them.
      text: text.includes('\b')
        ? text.replace(BACKSPACED_LINE_PATTERN, overwriteBackspacedText)
        : text
    }
  }

  if (rawOutput.output_type === 'error') {
    return {
      kind: 'error',
      name: typeof rawOutput.ename === 'string' ? rawOutput.ename : '',
      message: typeof rawOutput.evalue === 'string' ? rawOutput.evalue : '',
      traceback: concatIpynbMultilineString(rawOutput.traceback, 'traceback')
    }
  }

  return {
    kind: 'display',
    outputType: rawOutput.output_type,
    executionCount:
      typeof rawOutput.execution_count === 'number' ? rawOutput.execution_count : null,
    items: parseDisplayItems(rawOutput.data, rawOutput.metadata)
  }
}

function parseCell(rawCell: unknown, fallbackLanguage: string): IpynbCell | null {
  if (!isVisibleIpynbCell(rawCell)) {
    return null
  }
  const kind = rawCell.cell_type
  const outputs = Array.isArray(rawCell.outputs)
    ? rawCell.outputs
        .map(parseIpynbOutput)
        .filter((output): output is IpynbOutput => output !== null)
    : []
  const metadata = isPlainRecord(rawCell.metadata) ? rawCell.metadata : null

  return {
    id: typeof rawCell.id === 'string' ? rawCell.id : null,
    kind,
    language: kind === 'code' ? getCellLanguage(rawCell, fallbackLanguage) : kind,
    source: concatIpynbMultilineString(rawCell.source),
    executionCount: typeof rawCell.execution_count === 'number' ? rawCell.execution_count : null,
    outputs,
    editable: metadata?.editable !== false,
    deletable: metadata?.deletable !== false,
    ...(isPlainRecord(rawCell.attachments) ? { attachments: rawCell.attachments } : {})
  }
}

export function parseIpynb(content: string): ParsedIpynb {
  return parseIpynbWithRawCells(content).notebook
}

/** Apart from `ParsedIpynb`, which the viewer retains and must not hold the raw JSON. */
export function parseIpynbWithRawCells(content: string): {
  notebook: ParsedIpynb
  rawCells: unknown[]
} {
  const parsed = parseJsonWithoutByteOrderMark(content)
  if (!isPlainRecord(parsed)) {
    throw new Error('Notebook root must be a JSON object')
  }
  if (!Array.isArray(parsed.cells)) {
    throw new Error('Notebook is missing a cells array')
  }

  const language = getPreferredLanguage(parsed)
  const cells: IpynbCell[] = []
  const visibleIndices: number[] = []
  for (const [index, value] of parsed.cells.entries()) {
    const cell = parseCell(value, language)
    if (cell) {
      cells.push(cell)
      visibleIndices.push(index)
    }
  }

  const notebook = {
    language,
    cells,
    sourceText: content,
    visibleIndices,
    nbformatMinor: typeof parsed.nbformat_minor === 'number' ? parsed.nbformat_minor : 0
  }
  return { notebook, rawCells: parsed.cells }
}
