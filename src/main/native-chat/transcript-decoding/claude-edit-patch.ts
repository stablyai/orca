import type {
  NativeChatEditPatch,
  NativeChatEditPatchHunk
} from '../../../shared/native-chat/native-chat-types'
import { MAX_EDIT_LINES } from '../../../shared/native-chat/tools/native-chat-edit-model'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { extractString } from '../../../shared/text/trimmed-string'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { MAX_PRESERVED_EDIT_INPUT_BYTES } from '../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { jsonBytes } from '../agent-session-wire/publication/history/json-string-shortening'

const CUT_COUNTS_BYTES = 64
const MAX_SAVED_LINE_CHARS = 2_000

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
  const before = typeof result?.originalFile === 'string' ? result.originalFile : ''
  const after = editedFile(before, result)
  if (!before.includes('\t') && !after.includes('\t')) {
    return hunks
  }
  const oldFile = before.split(/\r?\n/)
  const newFile = after.split(/\r?\n/)
  return hunks.map((hunk) => {
    let oldNo = hunk.oldStart
    let newNo = hunk.newStart
    const lines = hunk.lines.map((line) => {
      const sign = line[0]
      if (sign === '\\') {
        return line
      }
      const row = sign === '-' ? oldFile[oldNo - 1] : newFile[newNo - 1]
      oldNo += Number(sign !== '+')
      newNo += Number(sign !== '-')
      const spaced = row?.replace(/^\t+/, (tabs) => '  '.repeat(tabs.length))
      return row !== undefined && line === `${sign}${spaced}` ? `${sign}${row}` : line
    })
    return { ...hunk, lines }
  })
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
  const patch = claudeEditPatch(
    message.tool_use_result ?? message.toolUseResult,
    MAX_PRESERVED_EDIT_INPUT_BYTES
  )
  return patch?.cut && holdsWholeEdit(input) ? null : patch
}

/** Whether the call's own snippets show everything it changed, so a cut patch would show less. */
function holdsWholeEdit(input: unknown): boolean {
  const call = asRecord(input)
  const edits = Array.isArray(call?.edits) ? call.edits : [call]
  return edits.every((entry) => {
    const edit = asRecord(entry)
    return typeof edit?.old_string === 'string' && edit.replace_all !== true
  })
}

/** Keeps the first rows a card can draw; `maxBytes` also bounds their JSON and clips a huge line, so
 *  one cannot hide the rest. A cut patch says so and counts every row. */
export function capEditPatch(patch: NativeChatEditPatch, maxBytes?: number): NativeChatEditPatch {
  const hunks: NativeChatEditPatchHunk[] = []
  let bytesLeft =
    maxBytes === undefined
      ? Number.POSITIVE_INFINITY
      : maxBytes - jsonBytes({ ...patch, hunks: [] }) - CUT_COUNTS_BYTES
  let rowsLeft = MAX_EDIT_LINES
  let added = 0
  let removed = 0
  let cut = false
  for (const hunk of patch.hunks) {
    const lines: string[] = []
    // The card draws a gap row between hunks.
    rowsLeft -= Number(hunks.length > 0)
    bytesLeft -= jsonBytes({ ...hunk, lines }) + 1
    for (const line of hunk.lines) {
      added += Number(line.startsWith('+'))
      removed += Number(line.startsWith('-'))
      if (rowsLeft <= 0 || bytesLeft <= 0) {
        cut = true
        continue
      }
      const clipped = maxBytes !== undefined && line.length > MAX_SAVED_LINE_CHARS
      const row = clipped ? `${sliceAtCodeUnitLimit(line, MAX_SAVED_LINE_CHARS)}…` : line
      cut ||= clipped
      rowsLeft -= 1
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
  return cut ? { ...patch, hunks, cut: patch.cut ?? { added, removed } } : patch
}
