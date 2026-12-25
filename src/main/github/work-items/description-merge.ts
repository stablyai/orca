import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { toLf } from '../../../shared/editor/saving/editor-line-endings'
import type { GitHubDescriptionEdit } from '../../../shared/work-items/issue-mutation-types'

type LineEdit = { start: number; end: number; lines: string[] }

// Keeps the comparison to a few milliseconds of the main process, whatever the texts are.
const MAX_CHANGED_LINES = 200

/** The diff can match a repeated line to the wrong copy, splitting one replacement into an addition
 *  and a later deletion; moves that deletion back up. */
function joinSplitReplacements(from: string[], edits: LineEdit[]): LineEdit[] {
  const joined: LineEdit[] = []
  for (const edit of edits) {
    const previous = joined.at(-1)
    const gap = previous ? edit.start - previous.end : 0
    const isSplit =
      previous !== undefined &&
      previous.lines.length > 0 &&
      edit.lines.length === 0 &&
      edit.end - edit.start >= gap &&
      from.slice(previous.end, edit.start).join('\n') ===
        from.slice(edit.end - gap, edit.end).join('\n')
    if (isSplit) {
      previous.end = edit.end - gap
    } else {
      joined.push(edit)
    }
  }
  return joined
}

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
  return joinSplitReplacements(from, edits)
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

/** How many lines `current` changes in `attempt`, or null unless it holds the edit from `base` to `attempt`:
 *  no line it wrote is missing, none it removed is back.
 *  New lines where it only deleted may be those lines reworded, so they count as back. */
async function changedLinesSince(
  base: string,
  attempt: string,
  current: string
): Promise<number | null> {
  const from = comparableLines(attempt)
  const undo = await lineEdits(from, comparableLines(base))
  const since = await lineEdits(from, comparableLines(current))
  if (!undo || !since) {
    return null
  }
  const removed = new Set(undo.flatMap((edit) => edit.lines).filter((line) => line.trim() !== ''))
  const isUndone = since.some(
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
  return isUndone
    ? null
    : since.reduce((sum, edit) => sum + edit.end - edit.start + edit.lines.length, 0)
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
  let startingText = baseBody
  let fewestChanges = Infinity
  for (const attempt of unconfirmedBodies.toReversed()) {
    const changes = await changedLinesSince(baseBody, attempt, current)
    if (changes !== null && changes < fewestChanges) {
      startingText = attempt
      fewestChanges = changes
    }
  }
  return mergeEdit(startingText, body, current)
}
