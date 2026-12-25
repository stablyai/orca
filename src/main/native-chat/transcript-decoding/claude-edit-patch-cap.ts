import type {
  NativeChatEditPatch,
  NativeChatEditPatchFile,
  NativeChatEditPatchHunk
} from '#shared/native-chat/native-chat-types'
import { MAX_EDIT_LINES } from '#shared/native-chat/tools/native-chat-edit-model'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { jsonBytes } from '../agent-session-wire/publication/history/json-string-shortening'

export const CUT_COUNTS_BYTES = 64
export const MAX_CUT_LINE_CHARS = 2_000

export function patchHunks(patch: NativeChatEditPatch): NativeChatEditPatchHunk[] {
  return patch.files?.length ? patch.files.flatMap((file) => file.hunks) : patch.hunks
}

export function countRows(patch: NativeChatEditPatch): { added: number; removed: number } {
  const counts = { added: 0, removed: 0 }
  for (const line of patchHunks(patch).flatMap((hunk) => hunk.lines)) {
    counts.added += Number(line.startsWith('+'))
    counts.removed += Number(line.startsWith('-'))
  }
  return counts
}

export function capEditPatchFiles(
  patch: NativeChatEditPatch,
  maxBytes?: number
): NativeChatEditPatch {
  if (maxBytes === undefined || !exceedsBytes(patch, maxBytes)) {
    return patch
  }
  const files = patch.files ?? []
  const capped: NativeChatEditPatchFile[] = []
  let bytesLeft = maxBytes - jsonBytes({ ...patch, hunks: [], files: [] }) - CUT_COUNTS_BYTES
  let cut = false
  for (const file of files) {
    const filePatch = capEditPatch(
      { filePath: file.filePath, hunks: file.hunks },
      Math.max(0, bytesLeft)
    )
    bytesLeft -= jsonBytes(filePatch)
    if (filePatch.hunks.length > 0) {
      capped.push({
        filePath: file.filePath,
        hunks: filePatch.hunks,
        ...(filePatch.cut ? { cut: filePatch.cut } : {})
      })
    }
    if (filePatch.cut || bytesLeft <= 0) {
      cut = true
      if (bytesLeft <= 0) {
        break
      }
    }
  }
  const result: NativeChatEditPatch = { ...patch, hunks: [], files: capped }
  if (cut) {
    result.cut = patch.cut ?? countRows(result)
  }
  return result
}

/** Keeps the first rows a card can draw, within `maxBytes` of JSON; past that a huge line is clipped,
 *  so it cannot hide the rest. A cut patch counts the whole edit's rows. */
export function capEditPatch(patch: NativeChatEditPatch, maxBytes?: number): NativeChatEditPatch {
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

export function exceedsBytes(patch: NativeChatEditPatch, maxBytes: number | undefined): boolean {
  if (maxBytes === undefined) {
    return false
  }
  // JSON is never shorter than its text, so a huge patch is not encoded to learn its size.
  const chars = patchHunks(patch).reduce(
    (total, hunk) => hunk.lines.reduce((sum, line) => sum + line.length, total),
    0
  )
  return chars > maxBytes || jsonBytes(patch) > maxBytes - CUT_COUNTS_BYTES
}
