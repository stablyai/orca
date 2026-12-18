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
  textAttachmentStorage?: { key: string; json?: string }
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
      text: concatIpynbMultilineString(rawOutput.text)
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

function textAttachmentStorage(cell: Record<string, unknown>): IpynbCell['textAttachmentStorage'] {
  const metadata = cell.metadata
  if (!isRecord(metadata)) {
    return
  }
  const attached = isRecord(cell.attachments)
  if (!attached && (cell.cell_type !== 'code' || Object.hasOwn(cell, 'attachments'))) {
    return
  }

  // Use the longest suffix so a pre-existing field survives even if a serializer reorders the keys.
  let key = TEXT_ATTACHMENTS
  for (const name of Object.keys(metadata)) {
    if (name.length > key.length && /^orca\.textCellAttachments_+$/.test(name)) {
      key = name
    }
  }
  if (attached) {
    return { key: Object.hasOwn(metadata, key) ? `${key}_` : key }
  }
  const value = metadata[key]
  if (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.json === 'string' &&
    Object.keys(value).length === 2
  ) {
    return { key, json: value.json }
  }
  return undefined
}

export function isTextCellAttachmentJson(json: string): boolean {
  try {
    const attachments: unknown = JSON.parse(json)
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
  } catch {
    return false
  }
}

function parseCell(rawCell: unknown, fallbackLanguage: string): IpynbCell | null {
  if (!isVisibleIpynbCell(rawCell)) {
    return null
  }
  const kind = rawCell.cell_type
  const storage = textAttachmentStorage(rawCell)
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
    ...(storage ? { textAttachmentStorage: storage } : {}),
    ...(isRecord(rawCell.attachments) ? { attachments: rawCell.attachments } : {})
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
