import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  parseJsonWithoutByteOrderMark,
  withByteOrderMarkOf
} from '../../../../../../shared/text/byte-order-mark'
import { detectDominantEol, restoreEol } from '../../markdown/source-scanning/markdown-line-endings'
import { isRecord, type IpynbCellKind } from './ipynb-parse'

function splitIpynbSource(source: string): string[] {
  if (!source) {
    return []
  }
  const lines: string[] = []
  let lineStart = 0
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) !== 10) {
      continue
    }
    lines.push(source.slice(lineStart, index + 1))
    lineStart = index + 1
  }
  if (lineStart < source.length) {
    lines.push(source.slice(lineStart))
  }
  return lines
}

function parseNotebookRoot(content: string): Record<string, unknown> {
  const parsed = parseJsonWithoutByteOrderMark(content)
  if (!isRecord(parsed)) {
    throw new Error('Notebook root must be a JSON object')
  }
  if (!Array.isArray(parsed.cells)) {
    throw new Error('Notebook is missing a cells array')
  }
  return parsed
}

function ensureCell(root: Record<string, unknown>, index: number): Record<string, unknown> {
  const cells = root.cells
  if (!Array.isArray(cells) || !isRecord(cells[index])) {
    throw new Error('Notebook cell no longer exists')
  }
  return cells[index]
}

// Why: Colab can write `<`, `>` and `&` as `\u003c`, and Python's json.dump every non-ASCII character.
const ESCAPED_CHARACTERS = [
  { raw: /</g, escape: /(?<!\\)(?:\\\\)*\\u003c/ },
  { raw: />/g, escape: /(?<!\\)(?:\\\\)*\\u003e/ },
  { raw: /&/g, escape: /(?<!\\)(?:\\\\)*\\u0026/ },
  { raw: /[\u0080-\uffff]/g, escape: /(?<!\\)(?:\\\\)*\\u(?!00[0-7])[\da-f]{4}/ }
]

const JSON_STRING = /"(?:[^"\\]|\\.)*"/g

/** Gives each string the spelling it had in `body`, so a file that mixes escaped and raw forms keeps both. */
function restoreStringSpellings(body: string, text: string): string {
  const spellings = new Map<string, string>()
  for (const token of body.match(JSON_STRING) ?? []) {
    if (token.includes('\\')) {
      const value: string = JSON.parse(token)
      // Only spellings JSON.stringify would not write itself need restoring.
      if (token !== JSON.stringify(value) && !spellings.has(value)) {
        spellings.set(value, token)
      }
    }
  }
  if (spellings.size === 0) {
    return text
  }
  return text.replace(JSON_STRING, (token) => {
    const value: string = token.includes('\\') ? JSON.parse(token) : token.slice(1, -1)
    return spellings.get(value) ?? token
  })
}

/** Writes `root` the way `content` is formatted, so a diff of the file shows only what changed. */
function serializeNotebook(content: string, root: Record<string, unknown>): string {
  const body = content.trim()
  const indent = /\n([ \t]*)\S/.exec(body)?.[1]
  // JSON.stringify cuts an indent to ten characters; write one tab per level (JSON escapes tabs in text) and widen it.
  const wide = indent !== undefined && indent.length > 10
  let text = JSON.stringify(root, null, indent === '' ? 1 : wide ? '\t' : indent)
  if (indent === '') {
    text = text.replace(/\n +/g, '\n')
  } else if (wide) {
    text = text.replace(/\n\t+/g, (tabs) => `\n${indent.repeat(tabs.length - 1)}`)
  }
  for (const { raw, escape } of ESCAPED_CHARACTERS) {
    if (escape.test(body) && body.search(raw) === -1) {
      text = text.replace(
        raw,
        (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
      )
    }
  }
  text = restoreStringSpellings(body, text)
  const trailing = content.slice(content.trimEnd().length)
  return withByteOrderMarkOf(content, restoreEol(text, detectDominantEol(content)) + trailing)
}

export function updateIpynbCellSource(content: string, index: number, source: string): string {
  const root = parseNotebookRoot(content)
  ensureCell(root, index).source = splitIpynbSource(source)
  return serializeNotebook(content, root)
}

export function updateIpynbCellSources(
  content: string,
  updates: { index: number; source: string }[]
): string {
  if (updates.length === 0) {
    return content
  }
  const root = parseNotebookRoot(content)
  for (const update of updates) {
    ensureCell(root, update.index).source = splitIpynbSource(update.source)
  }
  return serializeNotebook(content, root)
}

// Why: like VS Code's serializer, a cell in the notebook's own language carries no
// vscode.languageId, so Orca never persists its Monaco ids (e.g. `shell`) to the file.
function clearVscodeLanguageId(cell: Record<string, unknown>): void {
  if (!isRecord(cell.metadata)) {
    cell.metadata = {}
    return
  }
  const vscode = cell.metadata.vscode
  if (!isRecord(vscode)) {
    return
  }
  delete vscode.languageId
  if (Object.keys(vscode).length === 0) {
    delete cell.metadata.vscode
  }
}

export function updateIpynbCellKind(content: string, index: number, kind: IpynbCellKind): string {
  const root = parseNotebookRoot(content)
  const cell = ensureCell(root, index)
  cell.cell_type = kind
  if (kind === 'code') {
    cell.outputs = Array.isArray(cell.outputs) ? cell.outputs : []
    cell.execution_count = typeof cell.execution_count === 'number' ? cell.execution_count : null
    clearVscodeLanguageId(cell)
  } else {
    delete cell.outputs
    delete cell.execution_count
  }
  return serializeNotebook(content, root)
}

function nbformatMinor(root: Record<string, unknown>): number {
  return typeof root.nbformat_minor === 'number' ? root.nbformat_minor : 0
}

// Why: cell ids arrived in nbformat 4.5; older schemas reject one as an unknown property.
function newCellIdField(root: Record<string, unknown>): { id?: string } {
  return nbformatMinor(root) >= 5 ? { id: createBrowserUuid() } : {}
}

export function insertIpynbCell(content: string, index: number, kind: IpynbCellKind): string {
  const root = parseNotebookRoot(content)
  const cells = root.cells as unknown[]
  const nextCell: Record<string, unknown> = {
    cell_type: kind,
    ...newCellIdField(root),
    metadata: {},
    source: []
  }
  if (kind === 'code') {
    nextCell.execution_count = null
    nextCell.outputs = []
  }
  cells.splice(Math.min(Math.max(index, 0), cells.length), 0, nextCell)
  return serializeNotebook(content, root)
}

export function deleteIpynbCell(content: string, index: number): string {
  const root = parseNotebookRoot(content)
  const cells = root.cells as unknown[]
  if (cells.length <= 1) {
    cells.splice(0, cells.length, {
      cell_type: 'code',
      ...newCellIdField(root),
      metadata: {},
      execution_count: null,
      outputs: [],
      source: []
    })
  } else {
    cells.splice(index, 1)
  }
  return serializeNotebook(content, root)
}

export function moveIpynbCell(content: string, index: number, direction: -1 | 1): string {
  const root = parseNotebookRoot(content)
  const cells = root.cells as unknown[]
  const nextIndex = index + direction
  if (index < 0 || index >= cells.length || nextIndex < 0 || nextIndex >= cells.length) {
    return content
  }
  const [cell] = cells.splice(index, 1)
  cells.splice(nextIndex, 0, cell)
  return serializeNotebook(content, root)
}

export function updateIpynbCellRun(
  content: string,
  index: number,
  outputs: Record<string, unknown>[],
  executionCount: number | null
): string {
  const root = parseNotebookRoot(content)
  applyIpynbCellRun(root, index, outputs, executionCount)
  return serializeNotebook(content, root)
}

function applyIpynbCellRun(
  root: Record<string, unknown>,
  index: number,
  outputs: Record<string, unknown>[],
  executionCount: number | null
): void {
  const cell = ensureCell(root, index)
  // Like Jupyter, store stream text as lines so notebook diffs stay line-oriented.
  cell.outputs = outputs.map((output) =>
    output.output_type === 'stream' && typeof output.text === 'string'
      ? { ...output, text: splitIpynbSource(output.text) }
      : output
  )
  cell.execution_count = executionCount
}

export function updateIpynbCellRuns(
  content: string,
  updates: { index: number; outputs: Record<string, unknown>[]; executionCount: number | null }[]
): string {
  if (updates.length === 0) {
    return content
  }
  const root = parseNotebookRoot(content)
  let changed = false
  for (const update of updates) {
    try {
      applyIpynbCellRun(root, update.index, update.outputs, update.executionCount)
      changed = true
    } catch {
      // Preserve the successful prefix when a later cell no longer exists.
      break
    }
  }
  return changed ? serializeNotebook(content, root) : content
}

export function clearIpynbOutputs(content: string): string {
  const root = parseNotebookRoot(content)
  for (const cell of Array.isArray(root.cells) ? root.cells : []) {
    if (isRecord(cell) && cell.cell_type === 'code') {
      cell.outputs = []
      cell.execution_count = null
    }
  }
  return serializeNotebook(content, root)
}

/** Gives every cell an nbformat 4.5 id, as Jupyter does when it upgrades a 4.4 notebook. */
export function withIpynbCellIds(content: string): string {
  const root = parseNotebookRoot(content)
  const cells = Array.isArray(root.cells) ? root.cells.filter(isRecord) : []
  if (cells.every((cell) => typeof cell.id === 'string')) {
    return content
  }
  for (const cell of cells) {
    cell.id = typeof cell.id === 'string' ? cell.id : createBrowserUuid()
  }
  root.nbformat_minor = Math.max(nbformatMinor(root), 5)
  return serializeNotebook(content, root)
}
