import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { parseIpynb, type ParsedIpynb, type IpynbCellKind } from './ipynb-parse'
import { editIpynbJson, type CellEdits } from './ipynb-json-edit'

export type NotebookSource = string | ParsedIpynb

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
  const edits: CellEdits = new Map()
  for (const update of updates) {
    edits.set(rawCellIndex(notebook, update.index), { source: splitIpynbSource(update.source) })
  }
  return editIpynbJson(notebook, edits)
}

export function updateIpynbCellKind(
  content: NotebookSource,
  index: number,
  kind: IpynbCellKind
): string {
  const notebook = readNotebook(content)
  const changes =
    kind === 'code'
      ? { cell_type: kind }
      : { cell_type: kind, outputs: undefined, execution_count: undefined }
  return editIpynbJson(notebook, new Map([[rawCellIndex(notebook, index), changes]]))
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
  return editIpynbJson(notebook, new Map(), (cells, format) => {
    cells.splice(at ?? cells.length, 0, format(newCell(notebook, kind)))
  })
}

export function deleteIpynbCell(content: NotebookSource, index: number): string {
  const notebook = readNotebook(content)
  const at = notebook.visibleIndices[index]
  if (at === undefined) {
    return notebook.sourceText
  }
  return editIpynbJson(notebook, new Map(), (cells, format) => {
    if (notebook.cells.length === 1 && at < cells.length) {
      cells[at] = format(newCell(notebook, 'code'))
    } else {
      cells.splice(at, 1)
    }
  })
}

export function moveIpynbCell(content: NotebookSource, index: number, direction: -1 | 1): string {
  const notebook = readNotebook(content)
  const from = notebook.visibleIndices[index]
  const to = notebook.visibleIndices[index + direction]
  if (from === undefined || to === undefined) {
    return notebook.sourceText
  }
  return editIpynbJson(notebook, new Map(), (cells) => {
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
  return editIpynbJson(
    notebook,
    new Map([[rawCellIndex(notebook, index), storeRun({ index, outputs, executionCount })]])
  )
}

export function updateIpynbCellRuns(content: NotebookSource, updates: RunUpdate[]): string {
  if (!updates.length) {
    return typeof content === 'string' ? content : content.sourceText
  }
  const notebook = readNotebook(content)
  const edits: CellEdits = new Map()
  for (const update of updates) {
    const index = notebook.visibleIndices[update.index]
    // Preserve the successful prefix when a later cell no longer exists.
    if (index === undefined) {
      break
    }
    edits.set(index, storeRun(update))
  }
  return edits.size ? editIpynbJson(notebook, edits) : notebook.sourceText
}

export function clearIpynbOutputs(content: NotebookSource): string {
  const notebook = readNotebook(content)
  const edits: CellEdits = new Map()
  for (const [i, cell] of notebook.cells.entries()) {
    if (cell.kind === 'code') {
      edits.set(notebook.visibleIndices[i], 'clear')
    }
  }
  return edits.size ? editIpynbJson(notebook, edits) : notebook.sourceText
}

/** Gives every supported cell an nbformat 4.5 id, as Jupyter does when it upgrades a 4.4 notebook. */
export function withIpynbCellIds(content: NotebookSource): string {
  const notebook = readNotebook(content)
  const edits: CellEdits = new Map()
  for (const [i, cell] of notebook.cells.entries()) {
    if (cell.id === null) {
      edits.set(notebook.visibleIndices[i], { id: createBrowserUuid() })
    }
  }
  return edits.size
    ? editIpynbJson(notebook, edits, undefined, notebook.nbformatMinor < 5 ? 5 : undefined)
    : notebook.sourceText
}
