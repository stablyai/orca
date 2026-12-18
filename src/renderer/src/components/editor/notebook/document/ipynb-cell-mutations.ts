import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  parseJsonWithoutByteOrderMark,
  withByteOrderMarkOf
} from '../../../../../../shared/text/byte-order-mark'
import { isVisibleIpynbCell, isRecord, type IpynbCellKind } from './ipynb-parse'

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

type NotebookRoot = {
  document: Record<string, unknown>
  cells: unknown[]
  visibleIndices: number[]
}

function parseNotebookRoot(content: string): NotebookRoot {
  const parsed = parseJsonWithoutByteOrderMark(content)
  if (!isRecord(parsed)) {
    throw new Error('Notebook root must be a JSON object')
  }
  if (!Array.isArray(parsed.cells)) {
    throw new Error('Notebook is missing a cells array')
  }
  // Editor indices count only cells that parseIpynb displays.
  const visibleIndices: number[] = []
  for (let index = 0; index < parsed.cells.length; index += 1) {
    if (isVisibleIpynbCell(parsed.cells[index])) {
      visibleIndices.push(index)
    }
  }
  return { document: parsed, cells: parsed.cells, visibleIndices }
}

function ensureCell(root: NotebookRoot, index: number): Record<string, unknown> {
  const cell = root.cells[root.visibleIndices[index]]
  if (!isRecord(cell)) {
    throw new Error('Notebook cell no longer exists')
  }
  return cell
}

function serializeNotebook(content: string, root: NotebookRoot): string {
  return withByteOrderMarkOf(content, `${JSON.stringify(root.document, null, 1)}\n`)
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
    // Attachments belong only to Markdown/raw cells in nbformat.
    delete cell.attachments
    cell.outputs = Array.isArray(cell.outputs) ? cell.outputs : []
    cell.execution_count = typeof cell.execution_count === 'number' ? cell.execution_count : null
    clearVscodeLanguageId(cell)
  } else {
    delete cell.outputs
    delete cell.execution_count
  }
  return serializeNotebook(content, root)
}

function nbformatMinor(root: NotebookRoot): number {
  return typeof root.document.nbformat_minor === 'number' ? root.document.nbformat_minor : 0
}

// Why: cell ids arrived in nbformat 4.5; older schemas reject one as an unknown property.
function newCellIdField(root: NotebookRoot): { id?: string } {
  return nbformatMinor(root) >= 5 ? { id: createBrowserUuid() } : {}
}

export function insertIpynbCell(content: string, index: number, kind: IpynbCellKind): string {
  const root = parseNotebookRoot(content)
  const { cells, visibleIndices } = root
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
  cells.splice(visibleIndices[Math.max(index, 0)] ?? cells.length, 0, nextCell)
  return serializeNotebook(content, root)
}

export function deleteIpynbCell(content: string, index: number): string {
  const root = parseNotebookRoot(content)
  const { cells, visibleIndices } = root
  const rawIndex = visibleIndices[index]
  if (rawIndex === undefined) {
    return content
  }
  if (visibleIndices.length === 1) {
    cells.splice(rawIndex, 1, {
      cell_type: 'code',
      ...newCellIdField(root),
      metadata: {},
      execution_count: null,
      outputs: [],
      source: []
    })
  } else {
    cells.splice(rawIndex, 1)
  }
  return serializeNotebook(content, root)
}

export function moveIpynbCell(content: string, index: number, direction: -1 | 1): string {
  const root = parseNotebookRoot(content)
  const { cells, visibleIndices } = root
  const from = visibleIndices[index]
  const to = visibleIndices[index + direction]
  if (from === undefined || to === undefined) {
    return content
  }
  const cell = cells[from]
  cells[from] = cells[to]
  cells[to] = cell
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
  root: NotebookRoot,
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
  for (const cell of root.cells) {
    if (isRecord(cell) && cell.cell_type === 'code') {
      cell.outputs = []
      cell.execution_count = null
    }
  }
  return serializeNotebook(content, root)
}

/** Gives every supported cell an nbformat 4.5 id, as Jupyter does when it upgrades a 4.4 notebook. */
export function withIpynbCellIds(content: string): string {
  const root = parseNotebookRoot(content)
  const cells = root.cells.filter(isVisibleIpynbCell)
  if (cells.every((cell) => typeof cell.id === 'string')) {
    return content
  }
  for (const cell of cells) {
    cell.id = typeof cell.id === 'string' ? cell.id : createBrowserUuid()
  }
  root.document.nbformat_minor = Math.max(nbformatMinor(root), 5)
  return serializeNotebook(content, root)
}
