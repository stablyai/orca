import { parseJsonWithoutByteOrderMark } from '../../../../../../shared/text/byte-order-mark'

export type IpynbCellKind = 'code' | 'markdown' | 'raw'

export type IpynbOutput =
  | { kind: 'stream'; name: string; text: string }
  | { kind: 'error'; name: string; message: string; traceback: string }
  | { kind: 'display'; outputType: string; executionCount: number | null; items: IpynbOutputItem[] }

export type IpynbOutputItem = {
  mime: string
  value: unknown
}

export type IpynbCell = {
  id: string | null
  kind: IpynbCellKind
  language: string
  source: string
  executionCount: number | null
  outputs: IpynbOutput[]
  /** Images a markdown cell references as `attachment:<name>`, keyed by name. */
  attachments?: Record<string, unknown>
  textAttachmentStorage?:
    | { write: string; guard?: AttachmentGuard; raw?: boolean }
    | { restore: AttachmentField[] }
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
    isRecord(value) &&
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
  const metadata = isRecord(content.metadata) ? content.metadata : {}
  const languageInfo = isRecord(metadata.language_info) ? metadata.language_info : {}
  const kernelSpec = isRecord(metadata.kernelspec) ? metadata.kernelspec : {}
  const language =
    typeof languageInfo.name === 'string'
      ? languageInfo.name
      : typeof kernelSpec.language === 'string'
        ? kernelSpec.language
        : 'python'
  return translateKernelLanguageToMonaco(language)
}

function getCellLanguage(cell: Record<string, unknown>, fallback: string): string {
  const metadata = isRecord(cell.metadata) ? cell.metadata : {}
  const vscode = isRecord(metadata.vscode) ? metadata.vscode : {}
  return typeof vscode.languageId === 'string'
    ? translateKernelLanguageToMonaco(vscode.languageId)
    : fallback
}

function parseDisplayItems(data: unknown): IpynbOutputItem[] {
  if (!isRecord(data)) {
    return []
  }
  return Object.entries(data)
    .map(([mime, value]) => ({ mime, value }))
    .sort((a, b) => {
      const aIndex = DISPLAY_MIME_ORDER.indexOf(a.mime as (typeof DISPLAY_MIME_ORDER)[number])
      const bIndex = DISPLAY_MIME_ORDER.indexOf(b.mime as (typeof DISPLAY_MIME_ORDER)[number])
      return (aIndex === -1 ? 100 : aIndex) - (bIndex === -1 ? 100 : bIndex)
    })
}

export function parseIpynbOutput(rawOutput: unknown): IpynbOutput | null {
  if (!isRecord(rawOutput) || typeof rawOutput.output_type !== 'string') {
    return null
  }

  if (rawOutput.output_type === 'stream') {
    return {
      kind: 'stream',
      name: typeof rawOutput.name === 'string' ? rawOutput.name : 'stdout',
      text: collapseCarriageReturns(concatIpynbMultilineString(rawOutput.text))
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
    items: parseDisplayItems(rawOutput.data)
  }
}

// Code cells forbid attachments. Cell metadata follows a move even when the notebook has no IDs.
const TEXT_ATTACHMENTS = 'orca.textCellAttachments'

type AttachmentField = { key: string; value: unknown }
type AttachmentGuard = { version: 1; preserve: string; depth: number }

function isAttachmentRecord(value: unknown, fields: number): value is Record<string, unknown> {
  return isRecord(value) && value.version === 1 && Object.keys(value).length === fields
}

function cellAttachments(
  cell: Record<string, unknown>
): Pick<IpynbCell, 'attachments' | 'textAttachmentStorage'> {
  const metadata = isRecord(cell.metadata) ? cell.metadata : {}
  const attachments = isRecord(cell.attachments) ? cell.attachments : undefined
  const keys = Object.keys(metadata).filter((key) => /^orca\.textCellAttachments_*$/.test(key))
  const native = Object.hasOwn(cell, 'attachments')
  if (!keys.length && !native) {
    return {}
  }
  // Reserve every occupied name, even when another writer owns it.
  keys.sort((a, b) => b.length - a.length)
  const free = keys.length ? `${keys[0]}_` : TEXT_ATTACHMENTS
  if (native) {
    return {
      attachments,
      textAttachmentStorage: { write: free, raw: !isAttachmentBundle(attachments) }
    }
  }
  const records = keys.map((key) => ({ key, value: metadata[key] }))
  if (cell.cell_type === 'code') {
    return { textAttachmentStorage: { restore: records } }
  }

  // Older editors can switch the kind back without restoring the images. Leave the original in place.
  const saved = storedTextAttachments(records)
  if (!saved) {
    return {}
  }
  const guard = attachmentGuard(records, saved.key)
  const previous = guard && guard.depth < Number.MAX_SAFE_INTEGER ? guard : undefined
  return {
    attachments: saved.attachments,
    textAttachmentStorage: {
      write: previous?.key ?? free,
      guard: { version: 1, preserve: saved.key, depth: (previous?.depth ?? 0) + 1 }
    }
  }
}

function storedTextAttachments(
  records: AttachmentField[]
): { key: string; json: string; attachments?: Record<string, unknown> } | undefined {
  for (const { key, value } of records) {
    if (!isAttachmentRecord(value, 2)) {
      continue
    }
    // Keep malformed input reversible without accepting it as a valid attachment record.
    const expectsBundle = typeof value.json === 'string'
    const json = expectsBundle ? value.json : value.rawJson
    if (typeof json !== 'string') {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(json)
      if (expectsBundle === isAttachmentBundle(parsed)) {
        return { key, json, attachments: isRecord(parsed) ? parsed : undefined }
      }
    } catch {
      continue
    }
  }
  return undefined
}

// Count outstanding conversions so older editors can return to text without accumulating extra fields.
function attachmentGuard(
  records: AttachmentField[],
  saved: string
): { key: string; depth: number } | undefined {
  for (const { key, value } of records) {
    if (
      key.length > saved.length &&
      isAttachmentRecord(value, 3) &&
      value.preserve === saved &&
      typeof value.depth === 'number' &&
      Number.isSafeInteger(value.depth) &&
      value.depth > 0
    ) {
      return { key, depth: value.depth }
    }
  }
  return undefined
}

export function restoreTextAttachments(
  records: AttachmentField[]
): { key: string; json?: string; guard?: AttachmentGuard } | undefined {
  const saved = storedTextAttachments(records)
  if (!saved) {
    return undefined
  }
  const guard = attachmentGuard(records, saved.key)
  if (!guard) {
    return { key: saved.key, json: saved.json }
  }
  const depth = guard.depth - 1
  return { key: guard.key, guard: depth ? { version: 1, preserve: saved.key, depth } : undefined }
}

function isAttachmentBundle(attachments: unknown): attachments is Record<string, unknown> {
  return (
    isRecord(attachments) &&
    Object.values(attachments).every(
      (bundle) =>
        isRecord(bundle) &&
        Object.entries(bundle).every(
          ([mime, data]) =>
            /^application\/(?:.*\+)?json$/.test(mime) ||
            typeof data === 'string' ||
            (Array.isArray(data) && data.every((part) => typeof part === 'string'))
        )
    )
  )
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

  return {
    id: typeof rawCell.id === 'string' ? rawCell.id : null,
    kind,
    language: kind === 'code' ? getCellLanguage(rawCell, fallbackLanguage) : kind,
    source: concatIpynbMultilineString(rawCell.source),
    executionCount: typeof rawCell.execution_count === 'number' ? rawCell.execution_count : null,
    outputs,
    ...cellAttachments(rawCell)
  }
}

export function parseIpynb(content: string): ParsedIpynb {
  const parsed = parseJsonWithoutByteOrderMark(content)
  if (!isRecord(parsed)) {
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

  return {
    language,
    cells,
    sourceText: content,
    visibleIndices,
    nbformatMinor: typeof parsed.nbformat_minor === 'number' ? parsed.nbformat_minor : 0
  }
}
