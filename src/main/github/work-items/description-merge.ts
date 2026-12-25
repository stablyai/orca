import { toLf } from '../../../shared/editor/saving/editor-line-endings'

type LineEdit = { start: number; end: number; lines: string[] }

// Comparing two long, unrelated texts would block the host for seconds; giving up is a clash.
const MAX_CHANGED_LINES = 500

async function lineEdits(from: string[], to: string[]): Promise<LineEdit[] | null> {
  // A static import would make every pull request refresh load the agents chunk, where diff lives.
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
      edit.lines = [...edit.lines, ...part.value]
    } else {
      at += part.value.length
      edit.end = at
    }
  }
  return edits
}

function isSameEdit(a: LineEdit, b: LineEdit): boolean {
  return a.start === b.start && a.end === b.end && a.lines.join('\n') === b.lines.join('\n')
}

// GitHub's web form saves CRLF, and editors differ in the last line break.
function comparable(text: string): string {
  return toLf(text).trimEnd()
}

/** Applies the edit from `base` to `mine` on top of what others wrote; null when they clash. */
export async function mergeDescriptionEdit(
  base: string,
  mine: string,
  current: string
): Promise<string | null> {
  const from = comparable(base)
  const theirs = comparable(current)
  if (theirs === from) {
    return mine
  }
  const lines = from.split('\n')
  const ourEdits = await lineEdits(lines, comparable(mine).split('\n'))
  const theirEdits = await lineEdits(lines, theirs.split('\n'))
  if (!ourEdits || !theirEdits) {
    return null
  }
  const edits = [
    ...theirEdits,
    ...ourEdits.filter((edit) => !theirEdits.some((other) => isSameEdit(edit, other)))
  ].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: string[] = []
  let at = 0
  let previous: LineEdit | undefined
  for (const edit of edits) {
    // The second half: both added something at the same place, so their order is unknown.
    if (edit.start < at || edit.end === previous?.start) {
      return null
    }
    merged.push(...lines.slice(at, edit.start), ...edit.lines)
    at = edit.end
    previous = edit
  }
  return [...merged, ...lines.slice(at)].join('\n')
}
