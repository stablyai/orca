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
  const files = patch.files ?? []
  const capped: NativeChatEditPatchFile[] = []
  const wholeCut = patch.cut ?? countRows(patch)
  let bytesLeft =
    maxBytes === undefined
      ? Number.POSITIVE_INFINITY
      : maxBytes - jsonBytes({ ...patch, hunks: [], files: [] }) - CUT_COUNTS_BYTES
  let cut = patch.cut !== undefined
  let omitted = 0
  for (const [index, file] of files.entries()) {
    if (maxBytes !== undefined && index > 0) {
      bytesLeft -= 1
    }
    const filePatch = capEditPatch(
      { filePath: file.filePath, hunks: file.hunks },
      maxBytes === undefined ? undefined : Math.max(0, bytesLeft)
    )
    const fileCut = file.cut ?? filePatch.cut
    if (filePatch.hunks.length === 0) {
      omitted += files.length - index
      cut = true
      break
    }
    const retained: NativeChatEditPatchFile = {
      filePath: file.filePath,
      hunks: filePatch.hunks,
      ...(fileCut ? { cut: fileCut } : {})
    }
    bytesLeft -= jsonBytes(retained)
    capped.push(retained)
    if (fileCut || filePatch.cut) {
      cut = true
    }
    if (bytesLeft <= 0) {
      omitted += files.length - index - 1
      cut = true
      break
    }
  }
  const moreFilesTotal = (patch.moreFiles ?? 0) + omitted
  const moreFiles = Number.isSafeInteger(moreFilesTotal) ? moreFilesTotal : Number.MAX_SAFE_INTEGER
  const result: NativeChatEditPatch = {
    ...patch,
    hunks: [],
    files: capped
  }
  if (moreFiles > 0) {
    result.moreFiles = moreFiles
  } else {
    delete result.moreFiles
  }
  if (cut) {
    result.cut = wholeCut
  }
  if (maxBytes !== undefined) {
    while (result.files?.length && jsonBytes(result) > maxBytes) {
      result.files.pop()
      const nextMoreFiles = (result.moreFiles ?? 0) + 1
      result.moreFiles = Number.isSafeInteger(nextMoreFiles)
        ? nextMoreFiles
        : Number.MAX_SAFE_INTEGER
      result.cut = wholeCut
    }
  }
  return result
}

export function capPhoneEditPatchFiles(
  patch: NativeChatEditPatch,
  maxBytes: number,
  maxRows: number,
  maxHunks: number
): NativeChatEditPatch {
  const files = patch.files ?? []
  const capped: NativeChatEditPatchFile[] = []
  const wholeCut = patch.cut ?? countRows(patch)
  let bytesLeft = maxBytes - jsonBytes({ ...patch, hunks: [], files: [] }) - CUT_COUNTS_BYTES
  let cut = patch.cut !== undefined
  let omitted = 0
  for (const [index, file] of files.entries()) {
    if (index > 0) {
      bytesLeft -= 1
    }
    const rows = file.hunks.reduce((total, hunk) => total + hunk.lines.length, 0)
    const fewRows = file.hunks.length <= maxHunks && rows <= maxRows
    let retained: NativeChatEditPatchFile
    if (fewRows) {
      retained = {
        filePath: file.filePath,
        hunks: file.hunks,
        ...(file.cut ? { cut: file.cut } : {})
      }
    } else {
      const filePatch = capEditPatch(
        { filePath: file.filePath, hunks: file.hunks },
        Math.max(0, bytesLeft)
      )
      const fileCut = file.cut ?? filePatch.cut
      retained = {
        filePath: file.filePath,
        hunks: filePatch.hunks,
        ...(fileCut ? { cut: fileCut } : {})
      }
      if (retained.hunks.length === 0) {
        omitted += files.length - index
        cut = true
        break
      }
    }
    const bytes = jsonBytes(retained)
    if (bytes > bytesLeft) {
      omitted += files.length - index
      cut = true
      break
    }
    bytesLeft -= bytes
    capped.push(retained)
    if (retained.cut) {
      cut = true
    }
  }
  const total = (patch.moreFiles ?? 0) + omitted
  const moreFiles = total > 0 ? (Number.isSafeInteger(total) ? total : Number.MAX_SAFE_INTEGER) : 0
  const result: NativeChatEditPatch = { ...patch, hunks: [], files: capped }
  if (capped.length === 0 && files[0]) {
    result.filePath = files[0].filePath
  }
  if (moreFiles > 0) {
    result.moreFiles = moreFiles
  } else {
    delete result.moreFiles
  }
  if (cut) {
    result.cut = wholeCut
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
