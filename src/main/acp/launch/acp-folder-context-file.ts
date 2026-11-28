import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { assertFolderPathReal, isFolderPathReal } from '../../filesystem/real-folder-under-root'
import { BLOCK_END, BLOCK_START, header, markerLines } from './acp-folder-context-markers'
import { VIBE_AGENT_NAME, vibeOwnedRange } from './acp-folder-context-file-vibe'

// Markers match CRLF files too, so placed-block comparisons collapse \r\n first; a slice
// boundary can also split a \r\n pair, leaving one lone trailing \r, which is dropped. Lone \r
// inside the text is kept, so texts differing by more than line endings never compare equal.
const normalizeEol = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\r$/, '')

/** The block Orca writes for `rawText`, markers included; markers in the text itself are stripped. */
function orcaBlockFor(rawText: string): string {
  const text = rawText.replace(/<!--\s*orca:(begin|end)\s*-->/g, '')
  return `${BLOCK_START}\n${text}\n${BLOCK_END}`
}

/** Whether the file is one Orca wrote for `agentName`. */
function isOrcaOwned(existing: string, agentName: string): boolean {
  return agentName === VIBE_AGENT_NAME
    ? vibeOwnedRange(existing) !== null
    : existing.startsWith(header(agentName))
}

/** Orca's own file is replaced whole — for Mistral Vibe only its owned header+block range is;
 *  a file the user wrote keeps their text and gets Orca's block. */
function withOrcaText(existing: string | null, rawText: string, agentName: string): string {
  const text = rawText.replace(/<!--\s*orca:(begin|end)\s*-->/g, '')
  const block = orcaBlockFor(rawText)
  if (existing !== null && agentName === VIBE_AGENT_NAME) {
    const owned = vibeOwnedRange(existing)
    if (owned) {
      // Only trailing whitespace can follow the owned range, so this keeps it byte-for-byte.
      return `${header(VIBE_AGENT_NAME)}\n\n${block}${existing.slice(owned.end)}`
    }
  }
  if (existing === null || isOrcaOwned(existing, agentName)) {
    return agentName === VIBE_AGENT_NAME
      ? `${header(VIBE_AGENT_NAME)}\n\n${block}\n`
      : `${header(agentName)}\n\n${text}\n`
  }
  const range = orcaBlockRange(existing)
  if (range) {
    return existing.slice(0, range.start) + block + existing.slice(range.end)
  }
  // An exactly empty file gets the block alone, so removal can give it back byte-for-byte.
  // Trailing whitespace before the block is normalized; that predates the vibe path.
  return `${existing === '' ? '' : `${existing.trimEnd()}\n\n`}${block}\n`
}

function orcaBlockRange(existing: string): { start: number; end: number } | null {
  // Only markers alone on their lines count, so text that quotes them is left alone; the last
  // pair wins, so a stray one the user wrote earlier cannot swallow their text.
  const marks = [...markerLines(existing)]
  // Take the last begin that is followed by an end with no other begin between them.
  const start = marks.findLast((mark, i) => mark.kind === 'begin' && marks[i + 1]?.kind === 'end')
  const end = start && marks[marks.indexOf(start) + 1]
  return start && end ? { start: start.index, end: end.end } : null
}

/** The context path must stay inside the chat folder; callers pass constants. */
function assertInsideFolder(path: string): void {
  if (isAbsolute(path) || path.split(/[\\/]/).some((segment) => segment === '..')) {
    throw new Error(`folder context path must stay inside the folder: ${path}`)
  }
}

/** Writes Orca's text into `cwd`'s `path` whole, so the agent never reads a half-written file.
 *  A symlink on the way, or a file that cannot be read as UTF-8, stays untouched. The result is readable
 *  only by this host's user, a file the user wrote included, since it now carries the bot's
 *  instructions. An inheritable ACL the user set on the folder still applies on top of that.
 *  Resolves false when nothing was written, so a caller can tell a placed block from a no-op. */
export async function writeFolderContextFile(
  cwd: string,
  path: string,
  agentName: string,
  text: string
): Promise<boolean> {
  const result = await writeFolderContextFileResolved(
    await realpath(cwd).catch(() => resolve(cwd)),
    path,
    agentName,
    text
  )
  return result === 'published'
}

/** Same, for a cwd already resolved with realpath, to skip the redundant resolution per open.
 *  Resolves 'published' | 'untouched' | 'raced' so a caller can tell a deliberate no-op from a
 *  touchable file that lost every race to a concurrent saver. */
export async function writeFolderContextFileResolved(
  realCwd: string,
  path: string,
  agentName: string,
  text: string
): Promise<'published' | 'untouched' | 'raced'> {
  assertInsideFolder(path)
  // A linked folder on the way would carry the bot's instructions somewhere else: no-op.
  if (!(await isFolderPathReal(realCwd, path))) {
    return 'untouched'
  }
  const target = join(realCwd, path)
  const result = await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      if (!info) {
        await mkdir(dirname(target), { recursive: true })
        return null
      }
      // A link may point outside the folder or into a tracked file, so it is left as the user's.
      if (info.isSymbolicLink()) {
        return undefined
      }
      const content = await readUtf8(target).catch(() => undefined)
      // The file may have been swapped for a link between the two reads; never embed its target.
      const recheck = await lstat(target).catch(() => null)
      return content !== undefined && recheck !== null && !recheck.isSymbolicLink()
        ? content
        : undefined
    },
    (existing) => withOrcaText(existing, text, agentName),
    () => assertFolderPathReal(realCwd, path)
  )
  return result
}

/** Takes Orca's text back out of `cwd`'s `path`: deletes a file Orca wrote for `agentName`, or
 *  removes only Orca's block from a file the user wrote. A symlink, or a file that cannot be
 *  read as UTF-8, stays. Resolves false when Orca's block is still readable afterwards (a save
 *  landed on every pass, or it sits behind a symlink), so a leftover is reported, not silent.
 *  With `placedText`, only the block this open placed is removed, so a pass that outlives its
 *  caller cannot strip a block a later open wrote in the meantime. */
export async function removeFolderContextFile(
  cwd: string,
  path: string,
  agentName: string,
  placedText?: string
): Promise<boolean> {
  return removeFolderContextFileResolved(
    await realpath(cwd).catch(() => resolve(cwd)),
    path,
    agentName,
    placedText
  )
}

/** Same, for a cwd already resolved with realpath, to skip the redundant resolution per open. */
export async function removeFolderContextFileResolved(
  realCwd: string,
  path: string,
  agentName: string,
  placedText?: string
): Promise<boolean> {
  assertInsideFolder(path)
  // Normalized like the file side, so instruction text carrying its own CRs still matches.
  const placedBlock = placedText === undefined ? undefined : normalizeEol(orcaBlockFor(placedText))
  const target = join(realCwd, path)
  await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      return info?.isFile() ? readUtf8(target).catch(() => undefined) : undefined
    },
    (existing) =>
      existing === null ? undefined : withoutOrcaText(existing, agentName, placedBlock),
    () => assertFolderPathReal(realCwd, path)
  )
  return !(await readableBlock(target, agentName, placedBlock))
}

/** Whether an Orca block is still readable in `target`. A symlink is checked through: the agent
 *  reads through it, so a block in the link's target is still live — but only a regular-file
 *  target is read, so a link to a FIFO cannot hang the check. A file that is not UTF-8 is
 *  checked at byte level instead of claimed clean: the markers are ASCII, so a block can hide
 *  behind invalid bytes elsewhere in the file. */
async function readableBlock(
  target: string,
  agentName: string,
  placedBlock?: string
): Promise<boolean> {
  const info = await lstat(target).catch(() => null)
  // Absent, or not a file Orca could have written, leaves nothing of ours behind.
  if (!info || (!info.isFile() && !info.isSymbolicLink())) {
    return false
  }
  const followed = info.isSymbolicLink() ? await stat(target).catch(() => null) : info
  if (!followed?.isFile()) {
    return false
  }
  const current = await readUtf8(target).catch(() => undefined)
  if (current !== undefined) {
    return placedBlock !== undefined
      ? normalizeEol(current).includes(placedBlock)
      : isOrcaOwned(current, agentName) || orcaBlockRange(current) !== null
  }
  const bytes = await readFile(target).catch(() => null)
  if (bytes === null) {
    return false
  }
  // NUL-stripped so UTF-16 (either endian) still exposes the ASCII markers contiguously.
  const raw = bytes.toString('latin1').replace(/\0/g, '')
  return raw.includes(BLOCK_START) || raw.includes(header(agentName))
}

/** Orca's own file goes whole (null). From a file the user wrote only Orca's block goes, with the
 *  line break after it and the one blank line Orca put before it, so the user's bytes stay; with no
 *  block there is nothing to do (undefined). With `placedBlock`, only a matching block counts as
 *  Orca's — a block another open placed is left alone. */
function withoutOrcaText(
  existing: string,
  agentName: string,
  placedBlock?: string
): string | null | undefined {
  if (agentName === VIBE_AGENT_NAME) {
    const owned = vibeOwnedRange(existing)
    if (
      owned &&
      (placedBlock === undefined ||
        normalizeEol(existing.slice(0, owned.end)) ===
          `${header(VIBE_AGENT_NAME)}\n\n${placedBlock}`)
    ) {
      // Remove the header+block; delete the file only when nothing follows it.
      const rest = existing.slice(owned.end)
      const newline = /^\r?\n/.exec(rest)?.[0].length ?? 0
      const remainder = rest.slice(newline)
      return remainder === '' ? null : remainder
    }
  } else if (existing.startsWith(header(agentName))) {
    return placedBlock === undefined ? null : undefined
  }
  const range = orcaBlockRange(existing)
  if (!range) {
    return undefined
  }
  if (
    placedBlock !== undefined &&
    normalizeEol(existing.slice(range.start, range.end)) !== placedBlock
  ) {
    return undefined
  }
  let start = range.start
  let end = range.end + (/^\r?\n/.exec(existing.slice(range.end))?.[0].length ?? 0)
  const blankBefore = /(?:^|\n)(\r?\n)$/.exec(existing.slice(0, start))
  const blankAfter = /^\r?\n/.exec(existing.slice(end))
  if (blankBefore && (end === existing.length || blankAfter)) {
    start -= blankBefore[1].length
  }
  return existing.slice(0, start) + existing.slice(end)
}

const UPDATE_PASSES = 3

/** Puts `next(current)` in place of `target` (null deletes it) only while the file still holds the
 *  text it was made from, so a save landing meanwhile is never replaced; the next pass starts from
 *  that save. `read` returns null for no file and undefined for a file to leave alone; `next`
 *  returns undefined when there is nothing to change; `beforePublish` runs right before each
 *  publish, so a folder swapped for a symlink meanwhile is caught. Resolves 'published' when a pass
 *  published, 'untouched' when the file was left alone or had nothing to change, 'raced' when
 *  every pass lost to a concurrent saver. The result is readable only by this host's user, since
 *  it carries the bot's instructions. */
async function replaceWhileUnchanged(
  target: string,
  read: () => Promise<string | null | undefined>,
  next: (current: string | null) => string | null | undefined,
  beforePublish?: () => Promise<void>
): Promise<'published' | 'untouched' | 'raced'> {
  for (let pass = 0; pass < UPDATE_PASSES; pass++) {
    const current = await read()
    if (current === undefined) {
      return 'untouched'
    }
    // Rewritten even when equal, so a file made readable by others again goes back to 0600.
    const content = next(current)
    if (content === undefined) {
      return 'untouched'
    }
    await beforePublish?.()
    if (await publishIfUnchanged(target, current, content)) {
      return 'published'
    }
  }
  return 'raced'
}

/** False, changing nothing, when `target` no longer holds `expected`. The file never goes missing
 *  meanwhile, so no other writer mistakes it for absent; only a save landing between the last
 *  compare and the rename or removal is still replaced, as Node has no compare-and-swap. */
async function publishIfUnchanged(
  target: string,
  expected: string | null,
  content: string | null
): Promise<boolean> {
  const unchanged = async (): Promise<boolean> => (await readIfPresent(target)) === expected
  if (content === null) {
    if (!(await unchanged())) {
      return false
    }
    await rm(target, { force: true })
    return true
  }
  const staged = `${target}.${randomUUID()}`
  try {
    await writeFile(staged, content, { mode: 0o600 })
    if (expected === null) {
      return await createFrom(staged, target)
    }
    if (!(await unchanged())) {
      return false
    }
    await rename(staged, target)
    return true
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}

/** Links `staged` in as `target` only when no file took that name first. */
async function createFrom(staged: string, target: string): Promise<boolean> {
  try {
    await link(staged, target)
    return true
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST' && !isHardLinkUnsupported(error)) {
      throw error
    }
  }
  try {
    await copyFile(staged, target, constants.COPYFILE_EXCL)
    return true
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}

async function readIfPresent(path: string): Promise<string | null | undefined> {
  try {
    return await readUtf8(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Undefined for bytes that aren't UTF-8: written back as text they would come out changed. */
async function readUtf8(path: string): Promise<string | undefined> {
  const bytes = await readFile(path)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return undefined
  }
}
