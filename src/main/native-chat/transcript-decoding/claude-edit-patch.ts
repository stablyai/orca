import type {
  NativeChatEditPatch,
  NativeChatEditPatchHunk
} from '#shared/native-chat/native-chat-types'
import { MAX_EDIT_LINES } from '#shared/native-chat/tools/native-chat-edit-model'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { extractString } from '#shared/text/trimmed-string'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { MAX_PRESERVED_EDIT_INPUT_BYTES } from '../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { jsonBytes } from '../agent-session-wire/publication/history/json-string-shortening'

const CUT_COUNTS_BYTES = 64
const MAX_CUT_LINE_CHARS = 2_000
// Desktop and phone cards mark changed words only in lines up to this long.
const MAX_MARKED_LINE_CHARS = 300
const MAX_UNCUT_PHONE_ROWS = 400
const MAX_UNCUT_PHONE_HUNKS = 40

/** Resolved result hunks; call-side snippet pairs cannot supply real file line numbers. */
export function claudeEditPatch(
  toolUseResult: unknown,
  maxBytes?: number
): NativeChatEditPatch | null {
  const result = asRecord(toolUseResult)
  const raw = result?.structuredPatch
  if (!Array.isArray(raw)) {
    return null
  }
  const hunks = raw.flatMap((entry): NativeChatEditPatchHunk[] => {
    const hunk = asRecord(entry)
    return typeof hunk?.oldStart === 'number' &&
      typeof hunk.newStart === 'number' &&
      Array.isArray(hunk.lines)
      ? [
          {
            oldStart: hunk.oldStart,
            oldLines: typeof hunk.oldLines === 'number' ? hunk.oldLines : 0,
            newStart: hunk.newStart,
            newLines: typeof hunk.newLines === 'number' ? hunk.newLines : 0,
            lines: hunk.lines.filter((line) => typeof line === 'string')
          }
        ]
      : []
  })
  if (hunks.length === 0) {
    return null
  }
  const filePath = extractString(result?.filePath)
  const patch = capEditPatch({ ...(filePath ? { filePath } : {}), hunks }, maxBytes)
  return { ...patch, hunks: withFileTabs(patch.hunks, result) }
}

/** Claude writes a patch's leading tabs as two spaces each; the file's own rows get them back. */
function withFileTabs(
  hunks: NativeChatEditPatchHunk[],
  result: Record<string, unknown> | null
): NativeChatEditPatchHunk[] {
  if (!hunks.some((hunk) => hunk.lines.some(mayHaveLostTabs))) {
    return hunks
  }
  const before = typeof result?.originalFile === 'string' ? result.originalFile : ''
  const given = [before, result?.content, result?.newString]
  if (!given.some((text) => typeof text === 'string' && text.includes('\t'))) {
    return hunks
  }
  const oldFile = rowFinder(before)
  const newFile = editedRowFinder(before, result, hunks, oldFile.startOf(hunks[0].oldStart))
  return hunks.map((hunk) => {
    let oldNo = hunk.oldStart
    let newNo = hunk.newStart
    const lines = hunk.lines.map((line) => {
      const sign = line[0]
      if (sign === '\\') {
        return line
      }
      const [file, rowNo] = sign === '-' ? [oldFile, oldNo] : [newFile, newNo]
      oldNo += Number(sign !== '+')
      newNo += Number(sign !== '-')
      return mayHaveLostTabs(line) ? withRowTabs(line, file.text, file.startOf(rowNo)) : line
    })
    return { ...hunk, lines }
  })
}

function mayHaveLostTabs(line: string): boolean {
  return line.startsWith('  ', 1)
}

/** Finds where rows start by walking on from the last one asked for, so a large file is never split
 *  to repair a few of its rows. `text` may open at a later row than the file's first. */
function rowFinder(text: string, firstRowNo = 1) {
  let rowNo = firstRowNo
  let start = 0
  return {
    text,
    startOf(wanted: number): number | null {
      if (wanted < rowNo) {
        rowNo = firstRowNo
        start = 0
      }
      while (rowNo < wanted) {
        const end = text.indexOf('\n', start)
        if (end === -1) {
          return null
        }
        rowNo += 1
        start = end + 1
      }
      return rowNo === wanted ? start : null
    }
  }
}

/** Rows of the file after the edit, applying it only to the part the hunks cover when it can. */
function editedRowFinder(
  before: string,
  result: Record<string, unknown> | null,
  hunks: NativeChatEditPatchHunk[],
  hunksStart: number | null
) {
  const oldString = typeof result?.content === 'string' ? null : result?.oldString
  const firstEdit = typeof oldString === 'string' ? before.indexOf(oldString) : -1
  if (typeof oldString !== 'string' || firstEdit === -1 || hunksStart === null) {
    return rowFinder(editedFile(before, result))
  }
  // Nothing before the first edit moved, so the old row numbers still hold where this part opens.
  const from = Math.min(firstEdit, hunksStart)
  const firstRowNo = hunks[0].oldStart - before.slice(from, hunksStart).split('\n').length + 1
  const last = hunks.at(-1) ?? hunks[0]
  const hunksEnd = rowFinder(before.slice(from), firstRowNo).startOf(
    last.oldStart + last.lines.length
  )
  // An edit that starts inside the hunks may end after them.
  const to = hunksEnd === null ? before.length : from + hunksEnd + oldString.length
  return rowFinder(editedFile(before.slice(from, to), result), firstRowNo)
}

/** The patch line with the leading tabs of the file row at `start`, if it is that row. */
function withRowTabs(line: string, file: string, start: number | null): string {
  if (start === null) {
    return line
  }
  let textStart = start
  while (file[textStart] === '\t') {
    textStart += 1
  }
  const tabs = textStart - start
  const rest = line.slice(1 + tabs * 2)
  const end = textStart + rest.length
  const isRow =
    tabs > 0 &&
    line.startsWith('  '.repeat(tabs), 1) &&
    file.startsWith(rest, textStart) &&
    (end === file.length || file[end] === '\n' || file.startsWith('\r\n', end))
  return isRow ? `${line[0]}${file.slice(start, end)}` : line
}

function editedFile(before: string, result: Record<string, unknown> | null): string {
  if (typeof result?.content === 'string') {
    return result.content
  }
  const { oldString, newString, replaceAll } = result ?? {}
  if (typeof oldString !== 'string' || typeof newString !== 'string' || !oldString) {
    return before
  }
  return replaceAll === true
    ? before.replaceAll(oldString, () => newString)
    : before.replace(oldString, () => newString)
}

/** The patch a saved call carries, small enough to reach every client whole. A replayed transcript
 *  row spells the field `toolUseResult`. */
export function claudeJournalEditPatch(
  message: Record<string, unknown>,
  input: unknown
): NativeChatEditPatch | null {
  const toolUseResult = message.tool_use_result ?? message.toolUseResult
  const patch = claudeEditPatch(toolUseResult, MAX_PRESERVED_EDIT_INPUT_BYTES)
  // Without its rows the card draws the call's own text, with the patch's counts.
  return patch && callShowsMore(patch, input, toolUseResult)
    ? { ...patch, hunks: [], cut: patch.cut ?? countRows(patch) }
    : patch
}

/** Whether the call's snippets show the change better: the patch lost its tabs or some rows, or
 *  buries the change in lines too long for the card to mark the changed words. */
function callShowsMore(patch: NativeChatEditPatch, input: unknown, toolUseResult: unknown) {
  const call = asRecord(input)
  const multiple = Array.isArray(call?.edits)
  const edits = Array.isArray(call?.edits) ? call.edits.map(asRecord) : [call]
  if (edits.some((edit) => typeof edit?.old_string !== 'string')) {
    return false
  }
  const snippets = edits.flatMap((edit) =>
    [edit?.old_string, edit?.new_string].flatMap((text) =>
      typeof text === 'string' ? text.split('\n') : []
    )
  )
  const fileKnown = !multiple && typeof asRecord(toolUseResult)?.originalFile === 'string'
  if (!fileKnown && snippets.some((line) => line.includes('\t'))) {
    return true
  }
  const rows = patch.hunks.flatMap((hunk) => hunk.lines)
  if (edits.some((edit) => edit?.replace_all === true)) {
    // The call names one place of many, so even a cut patch shows more unless a line was clipped.
    return patch.cut !== undefined && rows.some((row) => row.length > MAX_CUT_LINE_CHARS)
  }
  return (
    patch.cut !== undefined ||
    (rows.some((row) => /^[+-]/.test(row) && row.length > MAX_MARKED_LINE_CHARS) &&
      snippets.every((line) => line.length <= MAX_MARKED_LINE_CHARS))
  )
}

/** The patch for a row a phone must fit. Clipping a patch of few rows could hide its change, so that
 *  one only loses its last hunks. */
export function claudePhoneEditPatch(patch: NativeChatEditPatch): NativeChatEditPatch {
  if (!exceedsBytes(patch, MAX_PRESERVED_EDIT_INPUT_BYTES)) {
    return patch
  }
  const rows = patch.hunks.reduce((total, hunk) => total + hunk.lines.length, 0)
  if (rows > MAX_UNCUT_PHONE_ROWS) {
    return capEditPatch(patch, MAX_PRESERVED_EDIT_INPUT_BYTES)
  }
  return patch.hunks.length > MAX_UNCUT_PHONE_HUNKS
    ? {
        ...patch,
        hunks: patch.hunks.slice(0, MAX_UNCUT_PHONE_HUNKS),
        cut: patch.cut ?? countRows(patch)
      }
    : patch
}

function countRows(patch: NativeChatEditPatch): { added: number; removed: number } {
  const counts = { added: 0, removed: 0 }
  for (const line of patch.hunks.flatMap((hunk) => hunk.lines)) {
    counts.added += Number(line.startsWith('+'))
    counts.removed += Number(line.startsWith('-'))
  }
  return counts
}

/** Keeps the first rows a card can draw, within `maxBytes` of JSON; past that a huge line is clipped,
 *  so it cannot hide the rest. A cut patch counts the whole edit's rows. */
function capEditPatch(patch: NativeChatEditPatch, maxBytes?: number): NativeChatEditPatch {
  const lineLimit = exceedsBytes(patch, maxBytes) ? MAX_CUT_LINE_CHARS : Number.POSITIVE_INFINITY
  const hunks: NativeChatEditPatchHunk[] = []
  let bytesLeft =
    maxBytes === undefined
      ? Number.POSITIVE_INFINITY
      : maxBytes - jsonBytes({ ...patch, hunks: [] }) - CUT_COUNTS_BYTES
  // One row over the card's own cap, so a client that ignores `cut` still marks it.
  let rowsLeft = MAX_EDIT_LINES + 1
  let cut = false
  for (const hunk of patch.hunks) {
    const lines: string[] = []
    // The card draws a gap row between hunks.
    rowsLeft -= Number(hunks.length > 0)
    bytesLeft -= jsonBytes({ ...hunk, lines }) + 1
    for (const line of hunk.lines) {
      if (rowsLeft <= 0 || bytesLeft <= 0) {
        cut = true
        break
      }
      const clipped = line.length > lineLimit
      const row = clipped ? `${sliceAtCodeUnitLimit(line, lineLimit)}…` : line
      cut ||= clipped
      // The card draws no row for `\ No newline at end of file`.
      rowsLeft -= Number(!line.startsWith('\\'))
      bytesLeft -= maxBytes === undefined ? 0 : jsonBytes(row) + 1
      if (bytesLeft >= 0) {
        lines.push(row)
      } else {
        cut = true
      }
    }
    if (lines.length > 0) {
      hunks.push({ ...hunk, lines })
    }
  }
  return cut || rowsLeft <= 0 ? { ...patch, hunks, cut: patch.cut ?? countRows(patch) } : patch
}

function exceedsBytes(patch: NativeChatEditPatch, maxBytes: number | undefined): boolean {
  if (maxBytes === undefined) {
    return false
  }
  // JSON is never shorter than its text, so a huge patch is not encoded to learn its size.
  const chars = patch.hunks.reduce(
    (total, hunk) => hunk.lines.reduce((sum, line) => sum + line.length, total),
    0
  )
  return chars > maxBytes || jsonBytes(patch) > maxBytes - CUT_COUNTS_BYTES
}
