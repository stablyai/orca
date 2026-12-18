// A `diff` node's rows from unified text (with or without `@@` headers) or `hunks`, numbered per side.
import { isTspRecord } from '../../../../../shared/tsp/tsp-prop-readers'

export type TspDiffRow =
  | { kind: 'add' | 'del' | 'context'; text: string; line?: number }
  | { kind: 'gap' }

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const FILE_HEADER =
  /^(?:diff --git |index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (?:from|to) )/

function pushLine(rows: TspDiffRow[], line: string, cursor: { old?: number; new?: number }): void {
  const marker = line[0]
  const text = line.slice(1)
  if (marker === '+') {
    rows.push({ kind: 'add', text, line: cursor.new })
    if (cursor.new !== undefined) {
      cursor.new++
    }
  } else if (marker === '-') {
    rows.push({ kind: 'del', text, line: cursor.old })
    if (cursor.old !== undefined) {
      cursor.old++
    }
  } else {
    rows.push({ kind: 'context', text: marker === ' ' ? text : line, line: cursor.new })
    if (cursor.old !== undefined) {
      cursor.old++
    }
    if (cursor.new !== undefined) {
      cursor.new++
    }
  }
}

export function tspDiffRowsFromText(text: string): TspDiffRow[] {
  const rows: TspDiffRow[] = []
  const cursor: { old?: number; new?: number } = {}
  // Lines the current hunk header still promises per side; inside them `--- x` is a deleted line.
  let left = { old: 0, new: 0 }
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const header = HUNK_HEADER.exec(line)
    if (header) {
      if (rows.length > 0) {
        rows.push({ kind: 'gap' })
      }
      cursor.old = Number(header[1])
      cursor.new = Number(header[3])
      left = { old: Number(header[2] ?? 1), new: Number(header[4] ?? 1) }
      continue
    }
    if ((left.old > 0 || left.new > 0) && /^(?:[-+ ]|$)/.test(line)) {
      if (line[0] !== '+') {
        left.old--
      }
      if (line[0] !== '-') {
        left.new--
      }
      pushLine(rows, line, cursor)
      continue
    }
    if (FILE_HEADER.test(line) || line.startsWith('\\')) {
      continue
    }
    if (line === '…' || line === '...') {
      rows.push({ kind: 'gap' })
      continue
    }
    pushLine(rows, line, cursor)
  }
  return rows
}

export function tspDiffRowsFromHunks(hunks: readonly unknown[]): TspDiffRow[] {
  const rows: TspDiffRow[] = []
  for (const hunk of hunks) {
    if (!isTspRecord(hunk) || !Array.isArray(hunk.lines)) {
      continue
    }
    if (rows.length > 0) {
      rows.push({ kind: 'gap' })
    }
    const cursor = {
      old: typeof hunk.oldStart === 'number' ? hunk.oldStart : undefined,
      new: typeof hunk.newStart === 'number' ? hunk.newStart : undefined
    }
    for (const line of hunk.lines) {
      if (typeof line === 'string') {
        pushLine(rows, line, cursor)
      }
    }
  }
  return rows
}
