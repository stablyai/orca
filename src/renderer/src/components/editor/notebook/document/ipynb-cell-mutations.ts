import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { parseIpynb, type ParsedIpynb, type IpynbCellKind } from '@/lib/editor/notebook/ipynb-parse'
import { editIpynbJson, type CellEdits } from './ipynb-json-edit'

type NotebookSource = string | ParsedIpynb

function readNotebook(source: NotebookSource): ParsedIpynb {
  return typeof source === 'string' ? parseIpynb(source) : source
}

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

function rawCellIndex(notebook: ParsedIpynb, index: number): number {
  const raw = notebook.visibleIndices[index]
  if (raw === undefined) {
    throw new Error('Notebook cell no longer exists')
  }
  return raw
}

export function updateIpynbCellSource(
  content: NotebookSource,
  index: number,
  source: string
): string {
  return updateIpynbCellSources(content, [{ index, source }])
}

export function updateIpynbCellSources(
  content: NotebookSource,
  updates: { index: number; source: string }[]
): string {
  if (!updates.length) {
    return typeof content === 'string' ? content : content.sourceText
  }
  const notebook = readNotebook(content)
  const edits: CellEdits = []
  for (const update of updates) {
    // Why: nbformat treats cell.metadata.editable as allowed unless explicitly false.
    if (notebook.cells[update.index]?.editable === false) {
      continue
    }
    edits[rawCellIndex(notebook, update.index)] = { source: splitIpynbSource(update.source) }
  }
  return edits.length ? editIpynbJson(notebook, edits) : notebook.sourceText
}

export function updateIpynbCellKind(
  content: NotebookSource,
  index: number,
  kind: IpynbCellKind
): string {
  const notebook = readNotebook(content)
  // Why: converting a cell's type mutates its content and metadata, so it requires editable permission.
  if (notebook.cells[index]?.editable === false) {
    return notebook.sourceText
  }
  const changes =
    kind === 'code'
      ? { cell_type: kind }
      : { cell_type: kind, outputs: undefined, execution_count: undefined }
  const edits: CellEdits = []
  edits[rawCellIndex(notebook, index)] = changes
  return editIpynbJson(notebook, edits)
}

function newCell(notebook: ParsedIpynb, kind: IpynbCellKind): Record<string, unknown> {
  return {
    cell_type: kind,
    ...(notebook.nbformatMinor >= 5 ? { id: createBrowserUuid() } : {}),
    metadata: {},
    source: [],
    ...(kind === 'code' ? { execution_count: null, outputs: [] } : {})
  }
}

export function insertIpynbCell(
  content: NotebookSource,
  index: number,
  kind: IpynbCellKind
): string {
  const notebook = readNotebook(content)
  const at = notebook.visibleIndices[Math.max(index, 0)]
  return editIpynbJson(notebook, [], (cells, format) => {
    cells.splice(at ?? cells.length, 0, format(newCell(notebook, kind)))
  })
}

/** Where a cell of an earlier version is now; null when it is gone or has no id of its own. */
export function findIpynbCellIndex(
  earlier: ParsedIpynb,
  index: number,
  latest: ParsedIpynb
): number | null {
  if (index === earlier.cells.length) {
    return latest.cells.length
  }
  const id = earlier.cells[index]?.id
  const matches = latest.cells.flatMap((cell, at) => (cell.id === id ? [at] : []))
  return id && matches.length === 1 ? matches[0] : null
}

/** The visible cell whose JSON holds a character of the notebook's text; -1 when none does. */
export function findIpynbCellAtOffset(notebook: ParsedIpynb, offset: number): number {
  let raw = -1
  let end = 0
  editIpynbJson(notebook, [], (cells) => {
    raw = cells.findIndex((cell) => {
      end = notebook.sourceText.indexOf(cell, end) + cell.length
      return end > offset
    })
  })
  return notebook.visibleIndices.indexOf(raw)
}

/** A cell taken out of a notebook, with what is needed to put it back. */
export type DeletedIpynbCell = {
  /** Its exact text in the file, so that numbers and outputs come back unchanged. */
  text: string
  /** Null when nothing tells the cell apart from the others. */
  id: string | null
  /** Raw positions, as they are once the cell is gone. */
  at: number
  neighbors: { id: string; at: number }[]
  /** The empty cell that replaced the only one. */
  standIn: string | undefined
  nbformatMinor: number
}

export function deleteIpynbCell(
  content: NotebookSource,
  index: number,
  onDeleted?: (cell: DeletedIpynbCell) => void
): string {
  const notebook = readNotebook(content)
  const at = notebook.visibleIndices[index]
  if (at === undefined) {
    return notebook.sourceText
  }
  // Why: a protected sole cell must stay untouched instead of triggering the empty-notebook fallback.
  if (notebook.cells[index]?.deletable === false) {
    return notebook.sourceText
  }
  let text: string | undefined
  let standIn: string | undefined
  const next = editIpynbJson(notebook, [], (cells, format) => {
    text = cells[at]
    if (notebook.cells.length === 1 && at < cells.length) {
      standIn = format(newCell(notebook, 'code'))
      cells[at] = standIn
    } else {
      cells.splice(at, 1)
    }
  })
  if (text !== undefined) {
    const { cells, visibleIndices, nbformatMinor } = notebook
    const id = cells[index].id
    const neighbors = [index - 1, index + 1].flatMap((i) => {
      const neighborId = cells[i]?.id
      return neighborId ? [{ id: neighborId, at: visibleIndices[i] - (i > index ? 1 : 0) }] : []
    })
    const unique = cells.filter((cell) => cell.id === id).length === 1
    onDeleted?.({ text, id: unique ? id : null, at, neighbors, standIn, nbformatMinor })
  }
  return next
}

/** Puts a deleted cell back beside its old neighbor, or at its old position when both are gone. */
export function restoreIpynbCell(content: NotebookSource, deleted: DeletedIpynbCell): string {
  const notebook = readNotebook(content)
  const positionOf = (id: string): number | undefined =>
    notebook.visibleIndices[notebook.cells.findIndex((cell) => cell.id === id)]
  // Why: the file may have been reloaded since, with the cell still in it.
  if (deleted.id !== null && positionOf(deleted.id) !== undefined) {
    return notebook.sourceText
  }
  let at = deleted.at
  for (const neighbor of deleted.neighbors) {
    const position = positionOf(neighbor.id)
    if (position !== undefined) {
      at = Math.max(0, at + position - neighbor.at)
      break
    }
  }
  const next = editIpynbJson(notebook, [], (cells) => {
    const standInAt = deleted.standIn === undefined ? -1 : cells.indexOf(deleted.standIn)
    if (standInAt === -1) {
      cells.splice(at, 0, deleted.text)
    } else {
      cells[standInAt] = deleted.text
    }
  })
  // Why: a run meanwhile moves an older notebook to 4.5, where every cell needs an id.
  return deleted.nbformatMinor < 5 && notebook.nbformatMinor >= 5 ? withIpynbCellIds(next) : next
}

export function moveIpynbCell(content: NotebookSource, index: number, direction: -1 | 1): string {
  const notebook = readNotebook(content)
  const from = notebook.visibleIndices[index]
  const to = notebook.visibleIndices[index + direction]
  if (from === undefined || to === undefined) {
    return notebook.sourceText
  }
  return editIpynbJson(notebook, [], (cells) => {
    if (from < cells.length && to < cells.length) {
      const cell = cells[from]
      cells[from] = cells[to]
      cells[to] = cell
    }
  })
}

type RunUpdate = {
  index: number
  outputs: Record<string, unknown>[]
  executionCount: number | null
}

function storeRun({ outputs, executionCount }: RunUpdate) {
  return {
    outputs: outputs.map((output) =>
      output.output_type === 'stream' && typeof output.text === 'string'
        ? { ...output, text: splitIpynbSource(output.text) }
        : output
    ),
    execution_count: executionCount
  }
}

export function updateIpynbCellRun(
  content: NotebookSource,
  index: number,
  outputs: Record<string, unknown>[],
  executionCount: number | null
): string {
  const notebook = readNotebook(content)
  const edits: CellEdits = []
  edits[rawCellIndex(notebook, index)] = storeRun({ index, outputs, executionCount })
  return editIpynbJson(notebook, edits)
}

export function updateIpynbCellRuns(content: NotebookSource, updates: RunUpdate[]): string {
  if (!updates.length) {
    return typeof content === 'string' ? content : content.sourceText
  }
  const notebook = readNotebook(content)
  const edits: CellEdits = []
  for (const update of updates) {
    const index = notebook.visibleIndices[update.index]
    // Preserve the successful prefix when a later cell no longer exists.
    if (index === undefined) {
      break
    }
    edits[index] = storeRun(update)
  }
  return edits.length ? editIpynbJson(notebook, edits) : notebook.sourceText
}

export function clearIpynbOutputs(content: NotebookSource): string {
  const notebook = readNotebook(content)
  const edits: CellEdits = []
  for (const [i, cell] of notebook.cells.entries()) {
    if (cell.kind === 'code') {
      edits[notebook.visibleIndices[i]] = 'clear'
    }
  }
  return edits.length ? editIpynbJson(notebook, edits) : notebook.sourceText
}

/** Gives every supported cell its own nbformat 4.5 id, as Jupyter does; a repeated id keeps its first cell. */
export function withIpynbCellIds(content: NotebookSource): string {
  const notebook = readNotebook(content)
  const seen = new Set<string>()
  const edits: CellEdits = []
  for (const [i, cell] of notebook.cells.entries()) {
    if (cell.id === null || seen.has(cell.id)) {
      edits[notebook.visibleIndices[i]] = { id: createBrowserUuid() }
    } else {
      seen.add(cell.id)
    }
  }
  return edits.length
    ? editIpynbJson(notebook, edits, undefined, notebook.nbformatMinor < 5 ? 5 : undefined)
    : notebook.sourceText
}
