import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { toLf } from '#shared/editor/saving/editor-line-endings'
import type { GitHubDescriptionEdit } from '#shared/work-items/issue-mutation-types'

type LineEdit = { start: number; end: number; lines: string[] }

// Keeps the comparison to a few milliseconds of the main process, whatever the texts are.
const MAX_CHANGED_LINES = 200

export const DESCRIPTION_NOT_SAVED = 'Failed to update description.'

/** The same addition or deletion made at `start`, or null when that would give another text:
 *  around a repeated line the diff has several places to choose from. */
function movedUpTo(from: string[], edit: LineEdit, start: number): LineEdit | null {
  const isAddition = edit.start === edit.end
  if (!isAddition && edit.lines.length > 0) {
    return null
  }
  const passed = from.slice(start, edit.start)
  const lines = [...passed, ...(isAddition ? edit.lines : from.slice(edit.start, edit.end))]
  const size = lines.length - passed.length
  if (lines.slice(size).join('\n') !== passed.join('\n')) {
    return null
  }
  return isAddition
    ? { start, end: start, lines: lines.slice(0, size) }
    : { start, end: start + size, lines: [] }
}

/** Rejoins one replacement, addition or deletion that the diff split around a repeated line. */
function joinSplitEdits(from: string[], edits: LineEdit[]): LineEdit[] {
  const joined: LineEdit[] = []
  for (const edit of edits) {
    const previous = joined.at(-1)
    const canJoin = edit.lines.length === 0 || previous?.start === previous?.end
    const rest = previous && canJoin ? movedUpTo(from, edit, previous.end) : null
    if (previous && rest) {
      previous.end = rest.end
      previous.lines.push(...rest.lines)
    } else {
      joined.push(edit)
    }
  }
  return joined
}

/** Moves additions clear of our edits where possible, then splits marker changes around the rest. */
function separateAdditions(from: string[], ours: LineEdit[], theirs: LineEdit[]): void {
  const splits: { at: number; additions: LineEdit[] }[] = []
  for (const [index, addition] of theirs.entries()) {
    if (!isAddition(addition)) {
      continue
    }
    const at = ours.findIndex((edit) => edit.start < addition.start && addition.start < edit.end)
    if (at === -1) {
      continue
    }
    const edit = ours[at]
    const theirLimit = theirs[index - 1]?.end ?? 0
    const ourLimit = Math.max(theirLimit, ours[at - 1]?.end ?? 0)
    const ourStart = addition.start - (edit.end - edit.start)
    const higherAddition = edit.start >= theirLimit && movedUpTo(from, addition, edit.start)
    const higherEdit = ourStart >= ourLimit && movedUpTo(from, edit, ourStart)
    if (higherAddition) {
      theirs[index] = higherAddition
    } else if (higherEdit) {
      ours[at] = higherEdit
    } else {
      const previous = splits.at(-1)
      if (previous?.at === at) {
        previous.additions.push(addition)
      } else {
        splits.push({ at, additions: [addition] })
      }
    }
  }
  // Check markup for the whole hunk and splice backwards to preserve earlier indices.
  for (let i = splits.length - 1; i >= 0; i--) {
    const { at, additions } = splits[i]
    const edit = ours[at]
    if (hasOnlyMarkerChanges(from, edit)) {
      ours.splice(at, 1, ...splitAtOurEdits(from, additions, edit))
    }
  }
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
  return joinSplitEdits(from, edits)
}

const isAddition = (edit: LineEdit): boolean => edit.start === edit.end
const hasMarkup = (lines: string[]): boolean =>
  lines.some((line) => line.trim() !== '' && (MARKUP_LINE.test(line) || /<[a-z/!]|-->/i.test(line)))
const LIST_MARKER = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/

/** Whether they only ticked, unticked or re-marked these lines. */
function hasOnlyMarkerChanges(from: string[], edit: LineEdit): boolean {
  const before = from.slice(edit.start, edit.end)
  return (
    edit.lines.length === before.length &&
    edit.lines.every(
      (line, index) => line.replace(LIST_MARKER, '') === before[index].replace(LIST_MARKER, '')
    )
  )
}

/** Whether they reworded these lines one for one, so a place between two of them is still the same place. */
function isRewordedInPlace(from: string[], edit: LineEdit): boolean {
  const before = from.slice(edit.start, edit.end)
  const texts = before.map((line) => line.replace(LIST_MARKER, ''))
  return (
    edit.lines.length === before.length &&
    !hasMarkup([...before, ...edit.lines]) &&
    (hasOnlyMarkerChanges(from, edit) ||
      edit.lines.every((line, index) => {
        const text = line.replace(LIST_MARKER, '')
        return (
          line === before[index] ||
          (!from.includes(line) && (text === texts[index] || !texts.includes(text)))
        )
      }))
  )
}

/** Whether they added our whole addition at the same place, and went on. */
function isSharedAddition(ours: LineEdit, theirs: LineEdit): boolean {
  return (
    isAddition(ours) &&
    isAddition(theirs) &&
    ours.start === theirs.start &&
    // Dropping a fence or tag could leave the other half of its pair alone.
    !hasMarkup(ours.lines) &&
    ours.lines.every((line, index) => line === theirs.lines[index])
  )
}

/** Splits their one-for-one edit where ours begin and end, so ours replace only the lines they change.
 *  Where we changed their lines, reworded text could be another item, so only marker changes are split. */
function splitAtOurEdits(from: string[], ours: LineEdit[], theirs: LineEdit): LineEdit[] {
  const inside = ours.filter((edit) => edit.start < theirs.end && theirs.start < edit.end)
  if (
    !inside.length ||
    inside.some((edit) => isAddition(edit) && hasMarkup(edit.lines)) ||
    !isRewordedInPlace(from, theirs) ||
    !(inside.every(isAddition) || hasOnlyMarkerChanges(from, theirs))
  ) {
    return [theirs]
  }
  const parts: LineEdit[] = []
  let start = theirs.start
  for (const edit of inside) {
    for (const end of [edit.start, edit.end]) {
      if (start < end && end < theirs.end) {
        parts.push({
          start,
          end,
          lines: theirs.lines.slice(start - theirs.start, end - theirs.start)
        })
        start = end
      }
    }
  }
  return [...parts, { start, end: theirs.end, lines: theirs.lines.slice(start - theirs.start) }]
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

// Lines such as a code fence or a rule repeat, so finding one elsewhere does not mean it moved.
const MARKUP_LINE = /^\s*(?:`{3}|~{3}|<\/?\w+>\s*$)|^[^\p{L}\p{N}]*$/u

/** Takes out of `kept` the lines `overridden` removed: a moved line is a removal and an addition. */
function withoutMovedLines(
  from: string[],
  blocks: LineEdit[],
  kept: LineEdit[],
  overridden: LineEdit[]
): LineEdit[] {
  const removed = overridden.flatMap((edit) => from.slice(edit.start, edit.end))
  const removedMarkup = new Set(removed.filter((line) => MARKUP_LINE.test(line)))
  const moved = removed.filter((line) => !removedMarkup.has(line))
  return kept.map((edit) => {
    // A part of a one-for-one edit changes its lines in place.
    if (!blocks.includes(edit)) {
      return edit
    }
    const lines = edit.lines.filter((line) => {
      const at = moved.indexOf(line)
      if (at !== -1) {
        moved.splice(at, 1)
      }
      return at === -1
    })
    const onlyItsMarkupLeft =
      lines.length < edit.lines.length &&
      lines.every((line) => line.trim() === '' || removedMarkup.has(line))
    return { ...edit, lines: onlyItsMarkupLeft ? [] : lines }
  })
}

// GitHub's web form saves CRLF, and editors differ in the last line break.
function comparableLines(text: string): string[] {
  const comparable = toLf(text).trimEnd()
  return comparable === '' ? [] : comparable.split('\n')
}

/** comparableLines cut the spaces after a side's last line; a line that was already there keeps its own. */
function withTrailingSpaces(from: string[], edit: LineEdit): LineEdit {
  const lastLine = edit.lines.at(-1)
  const original =
    edit.end === from.length &&
    from.slice(edit.start, edit.end).find((line) => line.trimEnd() === lastLine)
  return original ? { ...edit, lines: [...edit.lines.slice(0, -1), original] } : edit
}

/** Applies the edit from `base` to `mine` on top of what others wrote; on the same lines `mine` wins.
 *  Null when a side has too many changes to compare. */
async function mergeEdit(base: string, mine: string, current: string): Promise<string | null> {
  const from = comparableLines(base)
  const theirs = comparableLines(current)
  const ourEdits = await lineEdits(from, comparableLines(mine))
  const theirBlocks = await lineEdits(from, theirs)
  if (!ourEdits || !theirBlocks) {
    return null
  }
  separateAdditions(from, ourEdits, theirBlocks)
  const theirEdits = theirBlocks.flatMap((edit) => splitAtOurEdits(from, ourEdits, edit))
  const isReplaced = (edit: LineEdit): boolean => ourEdits.some((ours) => replaces(ours, edit))
  const kept = withoutMovedLines(
    from,
    theirBlocks,
    theirEdits.filter((edit) => !isReplaced(edit)),
    theirEdits.filter(isReplaced)
  )
  const unshared = ourEdits.filter((ours) => !kept.some((edit) => isSharedAddition(ours, edit)))
  const edits = [...kept, ...unshared]
    .map((edit) => withTrailingSpaces(from, edit))
    .sort((a, b) => a.start - b.start || a.end - b.end)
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

/** The text to save for an edit, or null when it cannot be told from what others wrote: a save can
 *  reach GitHub and still be reported as failed. */
export async function mergeDescriptionEdit(
  {
    body,
    baseBody,
    unconfirmedBodies = []
  }: { body: string; baseBody: string } & GitHubDescriptionEdit,
  current: string
): Promise<string | null> {
  const currentText = comparableLines(current).join('\n')
  const known = [baseBody, body, ...unconfirmedBodies]
  if (known.some((text) => comparableLines(text).join('\n') === currentText)) {
    return body
  }
  let startingText: string | null = null
  let fewestChanges = Infinity
  for (const attempt of unconfirmedBodies.toReversed()) {
    const changes = await changedLinesSince(baseBody, attempt, current)
    if (changes !== null && changes < fewestChanges) {
      startingText = attempt
      fewestChanges = changes
    }
  }
  if (startingText === null) {
    for (const attempt of unconfirmedBodies) {
      // Neither saved nor clearly unsaved: others may have reworded our lines.
      if ((await changedLinesSince(attempt, baseBody, current)) === null) {
        return null
      }
    }
  }
  return mergeEdit(startingText ?? baseBody, body, current)
}
