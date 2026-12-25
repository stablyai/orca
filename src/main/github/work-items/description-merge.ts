import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { toLf } from '../../../shared/editor/saving/editor-line-endings'
import type { GitHubDescriptionEdit } from '../../../shared/work-items/issue-mutation-types'

type LineEdit = { start: number; end: number; lines: string[] }

// Keeps the comparison to a few milliseconds of the main process, whatever the texts are.
const MAX_CHANGED_LINES = 200

async function lineEdits(from: string[], to: string[]): Promise<LineEdit[] | null> {
  // A static import would make every pull request refresh load the chunk where diff lives.
  const { diffArrays } = await import('diff')
  await yieldToEventLoop()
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

/** Whether our edit already decides these lines; an addition at or beside the same place is kept too, unless ours holds it. */
function replaces(ours: LineEdit, theirs: LineEdit): boolean {
  return (
    (ours.start < theirs.end && theirs.start < ours.end) ||
    (theirs.start === theirs.end &&
      (theirs.start === ours.start || theirs.start === ours.end) &&
      `\n${ours.lines.join('\n')}\n`.includes(`\n${theirs.lines.join('\n')}\n`))
  )
}

/** Takes out of `kept` the lines `overridden` removed: a moved line is a removal and an addition. */
function withoutMovedLines(from: string[], kept: LineEdit[], overridden: LineEdit[]): LineEdit[] {
  const moved = overridden
    .flatMap((edit) => from.slice(edit.start, edit.end))
    .filter((line) => line.trim() !== '')
  return kept.map((edit) => {
    const lines = edit.lines.filter((line) => {
      const at = moved.indexOf(line)
      if (at !== -1) {
        moved.splice(at, 1)
      }
      return at === -1
    })
    const onlySpacingLeft = lines.length < edit.lines.length && lines.join('').trim() === ''
    return { ...edit, lines: onlySpacingLeft ? [] : lines }
  })
}

// GitHub's web form saves CRLF, and editors differ in the last line break.
function comparableLines(text: string): string[] {
  const comparable = toLf(text).trimEnd()
  return comparable === '' ? [] : comparable.split('\n')
}

/** Applies the edit from `base` to `mine` on top of what others wrote; on the same lines `mine` wins. */
async function mergeEdit(base: string, mine: string, current: string): Promise<string> {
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
  const isReplaced = (edit: LineEdit): boolean => ourEdits.some((ours) => replaces(ours, edit))
  const edits = [
    ...withoutMovedLines(
      from,
      theirEdits.filter((edit) => !isReplaced(edit)),
      theirEdits.filter(isReplaced)
    ),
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

/** Whether `current` holds the edit from `base` to `attempt`: no line it wrote is missing, none it removed is back.
 *  New lines where it only deleted may be those lines reworded, so they count as back. */
async function holdsEdit(base: string, attempt: string, current: string): Promise<boolean> {
  const from = comparableLines(attempt)
  const undo = await lineEdits(from, comparableLines(base))
  const since = await lineEdits(from, comparableLines(current))
  if (!undo || !since) {
    return false
  }
  const removed = new Set(undo.flatMap((edit) => edit.lines).filter((line) => line.trim() !== ''))
  return !since.some(
    (edit) =>
      edit.lines.some((line) => removed.has(line)) ||
      undo.some(
        (ours) =>
          Math.max(ours.start, edit.start) < Math.min(ours.end, edit.end) ||
          (ours.start === ours.end &&
            edit.lines.length > 0 &&
            edit.start <= ours.start &&
            ours.start <= edit.end)
      )
  )
}

/** The text to save for an edit. A save can reach GitHub and still be reported as failed, so the
 *  retry's own earlier texts are not mistaken for what others wrote. */
export async function mergeDescriptionEdit(
  {
    body,
    baseBody,
    unconfirmedBodies = []
  }: { body: string; baseBody: string } & GitHubDescriptionEdit,
  current: string
): Promise<string> {
  for (const attempt of unconfirmedBodies.toReversed()) {
    if (await holdsEdit(baseBody, attempt, current)) {
      return mergeEdit(attempt, body, current)
    }
  }
  return mergeEdit(baseBody, body, current)
}
