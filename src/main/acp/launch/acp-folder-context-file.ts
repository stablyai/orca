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
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'

const header = (agentName: string) =>
  `<!-- Orca writes this file for ${agentName} chats in this folder; edits are replaced. -->`

const BLOCK_START = '<!-- orca:begin -->'
const BLOCK_END = '<!-- orca:end -->'

/** The agent name folder-context files use for Mistral Vibe. */
export const VIBE_AGENT_NAME = 'Mistral Vibe'

/** For Mistral Vibe, the range of a file that is exactly Orca's header line, a blank line and
 *  Orca's block — nothing else. Only that range is ever replaced or removed, and the file is
 *  deleted only when nothing follows it, so a cloned repo's file carrying the (public, in-source)
 *  header prefix but its own content is never replaced or deleted whole. Residual, documented:
 *  a file byte-identical to Orca's own output is indistinguishable without a nonce and is
 *  deleted whole. Other agents keep the legacy rule: the header alone marks an Orca-written file. */
function vibeOwnedRange(existing: string): { start: number; end: number } | null {
  const prefix = `${header(VIBE_AGENT_NAME)}\n\n`
  if (!existing.startsWith(prefix)) {
    return null
  }
  // Owned only when the whole file is the header plus complete block pairs (stacked blocks
  // included) and nothing else; any other layout is a user's file. One marker scan, O(n).
  const marks = [...existing.matchAll(/^<!-- orca:(begin|end) -->\r?$/gm)]
  let offset = prefix.length
  let end = 0
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const begin = marks[i]
    const endMark = marks[i + 1]
    if (begin[1] !== 'begin' || endMark[1] !== 'end' || begin.index !== offset) {
      break
    }
    end = endMark.index + endMark[0].length
    offset = end + (/^\r?\n/.exec(existing.slice(end))?.[0].length ?? 0)
  }
  return end > 0 && existing.slice(offset).trim() === '' ? { start: 0, end } : null
}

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
  const marks = [...existing.matchAll(/^<!-- orca:(begin|end) -->\r?$/gm)]
  // Take the last begin that is followed by an end with no other begin between them.
  const start = marks.findLast((mark, i) => mark[1] === 'begin' && marks[i + 1]?.[1] === 'end')
  const end = start && marks[marks.indexOf(start) + 1]
  return start && end ? { start: start.index, end: end.index + end[0].length } : null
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
  return writeFolderContextFileResolved(
    await realpath(cwd).catch(() => resolve(cwd)),
    path,
    agentName,
    text
  )
}

/** Same, for a cwd already resolved with realpath, to skip the redundant resolution per open. */
export async function writeFolderContextFileResolved(
  realCwd: string,
  path: string,
  agentName: string,
  text: string
): Promise<boolean> {
  assertInsideFolder(path)
  const folders = dirname(path)
    .split(/[\\/]/)
    .filter((segment) => segment && segment !== '.')
  // A linked folder on the way would carry the bot's instructions somewhere else.
  if ((await realFolderUnderRoot(realCwd, realCwd, folders)) === 'other') {
    return false
  }
  const target = join(realCwd, path)
  return replaceWhileUnchanged(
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
    (existing) => withOrcaText(existing, text, agentName)
  )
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
  const placedBlock = placedText === undefined ? undefined : orcaBlockFor(placedText)
  const target = join(realCwd, path)
  await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      return info?.isFile() ? readUtf8(target).catch(() => undefined) : undefined
    },
    (existing) =>
      existing === null ? undefined : withoutOrcaText(existing, agentName, placedBlock)
  )
  const info = await lstat(target).catch(() => null)
  // Absent, or not a file Orca could have written, leaves nothing of ours behind. A symlink is
  // checked through: the agent reads through it, so a block in the link's target is still live —
  // but only a regular-file target is read, so a link to a FIFO cannot hang the undo.
  if (!info || (!info.isFile() && !info.isSymbolicLink())) {
    return true
  }
  const followed = info.isSymbolicLink() ? await stat(target).catch(() => null) : info
  if (!followed?.isFile()) {
    return true
  }
  const current = await readUtf8(target).catch(() => undefined)
  if (current === undefined) {
    return true
  }
  if (placedBlock !== undefined) {
    return !current.includes(placedBlock)
  }
  return !(isOrcaOwned(current, agentName) || orcaBlockRange(current))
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
        existing.slice(0, owned.end) === `${header(VIBE_AGENT_NAME)}\n\n${placedBlock}`)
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
  if (placedBlock !== undefined && existing.slice(range.start, range.end) !== placedBlock) {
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
 *  returns undefined when there is nothing to change. Resolves true when a pass published, false
 *  when the file was left alone or every pass lost the race. The result is readable only by this
 *  host's user, since it carries the bot's instructions. */
async function replaceWhileUnchanged(
  target: string,
  read: () => Promise<string | null | undefined>,
  next: (current: string | null) => string | null | undefined
): Promise<boolean> {
  for (let pass = 0; pass < UPDATE_PASSES; pass++) {
    const current = await read()
    if (current === undefined) {
      return false
    }
    // Rewritten even when equal, so a file made readable by others again goes back to 0600.
    const content = next(current)
    if (content === undefined) {
      return false
    }
    if (await publishIfUnchanged(target, current, content)) {
      return true
    }
  }
  return false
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
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      return false
    }
    if (!isHardLinkUnsupported(error)) {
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
