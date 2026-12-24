import { lstat, readFile, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { normalizeEol } from '../../../shared/text/normalize-eol'
import { BLOCK_START, header, markerLines } from './acp-folder-context-markers'
import { VIBE_AGENT_NAME, vibeOwnedRange } from './acp-folder-context-file-vibe'
import { withoutRestoreLines } from './acp-folder-context-restore'

/** Undefined for bytes that aren't UTF-8: written back as text they would come out changed. */
export async function readUtf8(path: string): Promise<string | undefined> {
  const bytes = await readFile(path)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return undefined
  }
}

/** Whether the file is one Orca wrote for `agentName`. */
export function isOrcaOwned(existing: string, agentName: string): boolean {
  return agentName === VIBE_AGENT_NAME
    ? vibeOwnedRange(existing) !== null
    : existing.startsWith(header(agentName))
}

export function orcaBlockRange(existing: string): { start: number; end: number } | null {
  // Only markers alone on their lines count, so text that quotes them is left alone; the last
  // pair wins, so a stray one the user wrote earlier cannot swallow their text.
  const marks = [...markerLines(existing)]
  // Take the last begin that is followed by an end with no other begin between them.
  const start = marks.findLast((mark, i) => mark.kind === 'begin' && marks[i + 1]?.kind === 'end')
  const end = start && marks[marks.indexOf(start) + 1]
  return start && end ? { start: start.index, end: end.end } : null
}

/** Whether an Orca block is still readable in `target`. A symlink is checked through: the agent
 *  reads through it, so a block in the link's target is still live — but only a regular-file
 *  target is read, so a link to a FIFO cannot hang the check. A file that is not UTF-8 is
 *  checked at byte level instead of claimed clean: the markers are ASCII, so a block can hide
 *  behind invalid bytes elsewhere in the file. Fails closed: a state that cannot be checked
 *  (a fs error that is not a definitive absence) claims a live block, so a refusal or a
 *  leftover is reported rather than an open proceeding over unverified text. */
export async function readableBlock(
  target: string,
  agentName: string,
  placedBlock?: string
): Promise<boolean> {
  const info = await lstat(target).catch((error: unknown) =>
    isDefinitiveAbsence(error) ? null : 'unreadable'
  )
  // Absent, or not a file Orca could have written, leaves nothing of ours behind.
  if (info === null) {
    return false
  }
  if (info === 'unreadable' || (!info.isFile() && !info.isSymbolicLink())) {
    return info === 'unreadable'
  }
  if (info.isSymbolicLink()) {
    const followed = await stat(target).catch((error: unknown) =>
      isDefinitiveAbsence(error) ? null : 'unreadable'
    )
    if (followed === 'unreadable') {
      return true
    }
    // A dangling link has nothing to read; a non-file target cannot hold the text either.
    if (followed === null || !followed.isFile()) {
      return false
    }
  }
  const current = await readUtf8(target).catch((error: unknown) =>
    isDefinitiveAbsence(error) ? null : 'unreadable'
  )
  if (current === 'unreadable') {
    return true
  }
  if (current === null) {
    return false
  }
  if (current !== undefined) {
    return placedBlock !== undefined
      ? withoutRestoreLines(normalizeEol(current)).includes(placedBlock)
      : isOrcaOwned(current, agentName) || orcaBlockRange(current) !== null
  }
  const bytes = await readFile(target).catch((error: unknown) =>
    isDefinitiveAbsence(error) ? null : 'unreadable'
  )
  if (bytes === 'unreadable') {
    return true
  }
  if (bytes === null) {
    return false
  }
  // NUL-stripped so UTF-16 (either endian) still exposes the ASCII markers contiguously.
  const raw = bytes.toString('latin1').replace(/\0/g, '')
  return raw.includes(BLOCK_START) || raw.includes(header(agentName))
}
