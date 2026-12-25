import { toLf } from '../../../shared/editor/saving/editor-line-endings'

type LineEdit = { start: number; end: number; lines: string[] }

// Keeps the comparison to a few milliseconds of the main process, whatever the texts are.
const MAX_CHANGED_LINES = 200

async function lineEdits(from: string[], to: string[]): Promise<LineEdit[] | null> {
  // A static import would make every pull request refresh load the chunk where diff lives.
  const { diffArrays } = await import('diff')
  const parts = diffArrays(from, to, { maxEditLength: MAX_CHANGED_LINES })
  if (!parts) {
    return null
  }
  const edits: LineEdit[] = []
  let at = 0
  for (const part of parts) {
    if (!part.added && !part.removed) {
      at += part.value.length
      continue
    }
    let edit = edits.at(-1)
    if (!edit || edit.end !== at) {
      edit = { start: at, end: at, lines: [] }
      edits.push(edit)
    }
    if (part.added) {
      edit.lines.push(...part.value)
    } else {
      at += part.value.length
      edit.end = at
    }
  }
  return edits
}

/** Whether our edit already decides these lines; two additions at one place are both kept. */
function replaces(ours: LineEdit, theirs: LineEdit): boolean {
  return (
    (ours.start < theirs.end && theirs.start < ours.end) ||
    (ours.start === theirs.start &&
      ours.end === theirs.end &&
      ours.lines.join('\n') === theirs.lines.join('\n'))
  )
}

// GitHub's web form saves CRLF, and editors differ in the last line break.
function comparableLines(text: string): string[] {
  const comparable = toLf(text).trimEnd()
  return comparable === '' ? [] : comparable.split('\n')
}

/** Applies the edit from `base` to `mine` on top of what others wrote; on the same lines `mine` wins. */
export async function mergeDescriptionEdit(
  base: string,
  mine: string,
  current: string
): Promise<string> {
  const from = comparableLines(base)
  const theirs = comparableLines(current)
  if (theirs.join('\n') === from.join('\n')) {
    return mine
  }
  const ourEdits = await lineEdits(from, comparableLines(mine))
  const theirEdits = await lineEdits(from, theirs)
  if (!ourEdits || !theirEdits) {
    return mine
  }
  const edits = [
    ...theirEdits.filter((edit) => !ourEdits.some((ours) => replaces(ours, edit))),
    ...ourEdits
  ].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: string[] = []
  let at = 0
  for (const edit of edits) {
    merged.push(...from.slice(at, edit.start), ...edit.lines)
    at = edit.end
  }
  return [...merged, ...from.slice(at)].join('\n')
}
