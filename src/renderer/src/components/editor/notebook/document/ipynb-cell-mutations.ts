import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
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
  const parsed = JSON.parse(content) as unknown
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

/**
 * The indent the file was written with: Jupyter writes one space, other tools two, a tab or none.
 * Re-serializing with it keeps an edit from growing a large notebook by reformatting it.
 */
function notebookIndent(content: string): string {
  const open = content.indexOf('{')
  let lineStart = open + 1
  if (content.startsWith('\r\n', lineStart)) {
    lineStart += 2
  } else if (content.startsWith('\n', lineStart)) {
    lineStart += 1
  } else {
    return ''
  }
  let end = lineStart
  while (content[end] === ' ' || content[end] === '\t') {
    end += 1
  }
  return content.slice(lineStart, end)
}

/** Writes the edited notebook in the formatting it was read in, so the file grows only by the edit. */
function serializeNotebook(root: Record<string, unknown>, original: string): string {
  const text = JSON.stringify(root, null, notebookIndent(original))
  return original.endsWith('\n') ? `${text}\n` : text
}

export function updateIpynbCellSource(content: string, index: number, source: string): string {
  const root = parseNotebookRoot(content)
  ensureCell(root, index).source = splitIpynbSource(source)
  return serializeNotebook(root, content)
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
  return serializeNotebook(root, content)
}

export function updateIpynbCellKind(
  content: string,
  index: number,
  kind: IpynbCellKind,
  fallbackLanguage: string
): string {
  const root = parseNotebookRoot(content)
  const cell = ensureCell(root, index)
  cell.cell_type = kind
  if (kind === 'code') {
    cell.outputs = Array.isArray(cell.outputs) ? cell.outputs : []
    cell.execution_count = typeof cell.execution_count === 'number' ? cell.execution_count : null
    cell.metadata = isRecord(cell.metadata) ? cell.metadata : {}
    const metadata = cell.metadata as Record<string, unknown>
    const vscode = isRecord(metadata.vscode) ? metadata.vscode : {}
    metadata.vscode = { ...vscode, languageId: fallbackLanguage }
  } else {
    delete cell.outputs
    delete cell.execution_count
  }
  return serializeNotebook(root, content)
}

export function insertIpynbCell(
  content: string,
  index: number,
  kind: IpynbCellKind,
  language: string
): string {
  const root = parseNotebookRoot(content)
  const cells = root.cells as unknown[]
  const nextCell: Record<string, unknown> = {
    cell_type: kind,
    id: createBrowserUuid(),
    metadata: {},
    source: []
  }
  if (kind === 'code') {
    nextCell.execution_count = null
    nextCell.outputs = []
    nextCell.metadata = { vscode: { languageId: language } }
  }
  cells.splice(Math.min(Math.max(index, 0), cells.length), 0, nextCell)
  return serializeNotebook(root, content)
}

export function deleteIpynbCell(content: string, index: number): string {
  const root = parseNotebookRoot(content)
  const cells = root.cells as unknown[]
  if (cells.length <= 1) {
    cells.splice(0, cells.length, {
      cell_type: 'code',
      id: createBrowserUuid(),
      metadata: {},
      execution_count: null,
      outputs: [],
      source: []
    })
  } else {
    cells.splice(index, 1)
  }
  return serializeNotebook(root, content)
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
  return serializeNotebook(root, content)
}

export function updateIpynbCellRun(
  content: string,
  index: number,
  outputs: Record<string, unknown>[],
  executionCount: number | null
): string {
  const root = parseNotebookRoot(content)
  applyIpynbCellRun(root, index, outputs, executionCount)
  return serializeNotebook(root, content)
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
  return changed ? serializeNotebook(root, content) : content
}

export function clearIpynbOutputs(content: string): string {
  const root = parseNotebookRoot(content)
  for (const cell of Array.isArray(root.cells) ? root.cells : []) {
    if (isRecord(cell) && cell.cell_type === 'code') {
      cell.outputs = []
      cell.execution_count = null
    }
  }
  return serializeNotebook(root, content)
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
  root.nbformat_minor = Math.max(
    typeof root.nbformat_minor === 'number' ? root.nbformat_minor : 0,
    5
  )
  return serializeNotebook(root, content)
}
