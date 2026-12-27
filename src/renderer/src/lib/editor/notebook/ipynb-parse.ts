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

// oxlint-disable-next-line no-control-regex -- matches the backspace byte spinners erase their last frame with.
const BACKSPACED_LINE_PATTERN = /(?<![^\n])[^\n\x08]*\x08[^\n]*/g

// Backspaces, carriage returns, whole escape sequences (colors), and the text between them.
const STREAM_TOKEN_PATTERN =
  // oxlint-disable-next-line no-control-regex -- matches the control bytes a backspace must not split.
  /\x08+|\r+|\x1b(?:\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])|[^\x08\r\x1b]+|\x1b/g

/** Like Jupyter, a backspace erases the character before it on its line (conda and pip spinners). */
function eraseBackspacedCharacters(line: string): string {
  const kept: string[] = []
  let pending = 0
  let rewritten = false
  // Why: from the end, each run of text is cut once, however many backspaces follow it.
  for (const token of (line.match(STREAM_TOKEN_PATTERN) ?? []).toReversed()) {
    let end = token.length
    if (token.startsWith('\b')) {
      pending += end
      continue
    }
    if (token.startsWith('\r')) {
      // Text written after this return, even if erased since, already replaced what came before it.
      if (rewritten) {
        break
      }
      // A carriage return already put the cursor at the line start, where a backspace does nothing.
      pending = 0
    } else {
      rewritten = true
      while (!token.startsWith('\u001b') && pending > 0 && end > 0) {
        // An emoji is two columns wide, so spinners step back over it with one or two backspaces.
        const units = (token.codePointAt(end - 2) ?? 0) > 0xffff ? 2 : 1
        end -= units
        pending = Math.max(0, pending - units)
      }
    }
    kept.push(token.slice(0, end))
  }
  return kept.toReversed().join('')
}

/** Applies terminal-style `\b` and `\r` rewrites (spinners, progress bars), keeping a trailing `\r` for the next chunk. */
export function collapseStreamRewrites(text: string): string {
  const erased = text.includes('\b')
    ? text.replace(BACKSPACED_LINE_PATTERN, eraseBackspacedCharacters)
    : text
  if (!erased.includes('\r')) {
    return erased
  }
  // Why: the lookbehinds keep both passes linear; `^` with `m` would also restart after every U+2028/U+2029.
  return erased.replace(/(?<!\r)\r+\n/g, '\n').replace(/(?<![^\n])[^\n]*\r(?=[^\r\n])/g, '')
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
  return Object.entries(data)
    .map(([mime, value]): IpynbOutputItem => {
      const size = isPlainRecord(metadata) && mime.startsWith('image/') ? metadata[mime] : null
      return isPlainRecord(size)
        ? {
            mime,
            value,
            width: imageDisplaySize(size.width),
            height: imageDisplaySize(size.height)
          }
        : { mime, value }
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
    return {
      kind: 'stream',
      name: typeof rawOutput.name === 'string' ? rawOutput.name : 'stdout',
      text: collapseStreamRewrites(concatIpynbMultilineString(rawOutput.text))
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
