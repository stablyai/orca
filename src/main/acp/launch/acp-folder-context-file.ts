import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import {
  chmod,
  chown,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'

const header = (agentName: string) =>
  `<!-- Orca writes this file for ${agentName} chats in this folder; edits are replaced. -->`

const BLOCK_START = '<!-- orca:begin -->'
const BLOCK_END = '<!-- orca:end -->'

/** Orca's own file is replaced whole; a file the user wrote keeps their text and gets Orca's block. */
function withOrcaText(existing: string | null, rawText: string, agentName: string): string {
  const text = rawText.replace(/<!--\s*orca:(begin|end)\s*-->/g, '')
  if (existing === null || existing.startsWith(header(agentName))) {
    return `${header(agentName)}\n\n${text}\n`
  }
  const block = `${BLOCK_START}\n${text}\n${BLOCK_END}`
  const range = orcaBlockRange(existing)
  if (range) {
    return existing.slice(0, range.start) + block + existing.slice(range.end)
  }
  return `${existing.trimEnd()}\n\n${block}\n`
}

function orcaBlock(existing: string | null): string | null {
  const range = existing === null ? null : orcaBlockRange(existing)
  return (range && existing?.slice(range.start, range.end)) ?? null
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

/** Writes Orca's text into `cwd`'s `path` whole, so the agent never reads a half-written file.
 *  A symlink on the way, or a file that cannot be read as UTF-8, stays untouched. The result is readable
 *  only by this host's user, a file the user wrote included, since it now carries the bot's
 *  instructions. An inheritable ACL the user set on the folder still applies on top of that. */
export async function writeFolderContextFile(
  cwd: string,
  path: string,
  agentName: string,
  text: string
): Promise<void> {
  const realCwd = await realpath(cwd).catch(() => cwd)
  const folders = dirname(path)
    .split(/[\\/]/)
    .filter((segment) => segment && segment !== '.')
  // A linked folder on the way would carry the bot's instructions somewhere else.
  if ((await realFolderUnderRoot(cwd, realCwd, folders)) === 'other') {
    return
  }
  const target = join(realCwd, path)
  await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      if (!info) {
        await mkdir(dirname(target), { recursive: true })
        return null
      }
      // A link may point outside the folder or into a tracked file, so it is left as the user's.
      return info.isSymbolicLink() ? undefined : readUtf8(target).catch(() => undefined)
    },
    (existing) => withOrcaText(existing, text, agentName)
  )
}

/** Takes Orca's text back out of `cwd`'s `path`: deletes a file Orca wrote for `agentName`, or
 *  removes only Orca's block from a file the user wrote. A symlink, or a file that cannot be
 *  read as UTF-8, stays. */
export async function removeFolderContextFile(
  cwd: string,
  path: string,
  agentName: string
): Promise<void> {
  const target = join(await realpath(cwd).catch(() => cwd), path)
  await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      return info?.isFile() ? readUtf8(target).catch(() => undefined) : undefined
    },
    (existing) => (existing === null ? undefined : withoutOrcaText(existing, agentName))
  )
}

/** Orca's own file goes whole (null). From a file the user wrote only Orca's block goes, with the
 *  line break after it and the one blank line Orca put before it, so the user's bytes stay; with no
 *  block there is nothing to do (undefined). */
function withoutOrcaText(existing: string, agentName: string): string | null | undefined {
  if (existing.startsWith(header(agentName))) {
    return null
  }
  const range = orcaBlockRange(existing)
  if (!range) {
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

type FileMode = Pick<Stats, 'mode' | 'uid' | 'gid'>

/** Gives `path` the mode, owner and group a file had; when that owner or group can't be given back,
 *  only this user keeps access, at least to read it, rather than handing the mode's group bits to
 *  another group. */
async function restoreFileMode(path: string, { mode, uid, gid }: FileMode): Promise<void> {
  const notOwned = await chown(path, uid, gid).catch(() => true)
  await chmod(path, notOwned ? (mode & 0o700) | 0o400 : mode & 0o777)
}

/** Temporarily installs rules while the agent snapshots them; restores the user's exact bytes if
 * they did not edit the file during the open. The caller serializes opens of the same folder. */
export async function placeFolderContextForOpen(
  cwd: string,
  path: string,
  agentName: string,
  text: string | null
): Promise<() => Promise<void>> {
  const folders = dirname(path).split(/[\\/]/)
  const target = join(cwd, path)
  let readMode: Stats | undefined
  const read = async () => {
    readMode = undefined
    if ((await realFolderUnderRoot(cwd, cwd, folders)) === 'other') {
      return undefined
    }
    try {
      const info = await lstat(target)
      if (!info.isFile()) {
        return undefined
      }
      readMode = process.platform === 'win32' ? undefined : info
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    }
    return readUtf8(target)
  }
  let original: string | null = null
  let originalMode: FileMode | undefined
  let published: string | null = null
  let hadOrcaText = false
  const installed = await replaceWhileUnchanged(
    target,
    read,
    (current) => {
      const base = current === null ? undefined : withoutOrcaText(current, agentName)
      hadOrcaText ||= base !== undefined
      original = base === undefined ? current : base
      originalMode = readMode
      // From the current file, so only Orca's last pair is replaced and an earlier one stays the user's.
      published = text === null ? original : withOrcaText(current ?? '', text, agentName)
      return (text === null && base === undefined) || (current === null && published === null)
        ? undefined
        : published
    },
    {
      prepare: async () => {
        if ((await realFolderUnderRoot(cwd, cwd, folders)) === 'missing') {
          await mkdir(dirname(target), { recursive: true })
        }
      },
      // Taking a stale block out adds no bot text, so the file keeps its current mode.
      mode: () => (text === null ? readMode : undefined)
    }
  )
  if (!installed && (text !== null || hadOrcaText)) {
    throw new Error(`${agentName} could not publish this chat's standing instructions safely`)
  }
  // The file Orca staged; only it carries the private mode Orca published with.
  const publishedFile = originalMode && text !== null ? await lstat(target).catch(() => null) : null
  return async () => {
    if (text === null) {
      return
    }
    const ownedBlock = orcaBlock(published)
    const originalBlock = orcaBlock(original)
    // Left as it is: the mode of a file without bot text, or null when its block was edited.
    let keptMode: Stats | null | undefined
    const removed = await replaceWhileUnchanged(
      target,
      read,
      (current) => {
        if (current === published) {
          return original
        }
        const block = orcaBlock(current)
        if (current !== null && block !== null && block === ownedBlock) {
          return withoutOrcaText(current, agentName)
        }
        // An edited block may still hold bot text: it stays private and the cleanup reports it.
        keptMode = block !== null && block !== originalBlock ? null : readMode
        return undefined
      },
      { mode: () => originalMode }
    )
    if (!removed || keptMode === null) {
      throw new Error(`${agentName} could not remove this chat's standing instructions safely`)
    }
    // A save into Orca's file without the block keeps the private mode Orca published with; a mode
    // the user set, or a file that replaced Orca's, stays as it is.
    const ownFile = keptMode?.dev === publishedFile?.dev && keptMode?.ino === publishedFile?.ino
    if (originalMode && keptMode && ownFile && (keptMode.mode & 0o777) === 0o600) {
      await restoreFileMode(target, originalMode)
    }
  }
}

const UPDATE_PASSES = 3

/** Puts `next(current)` in place of `target` (null deletes it) only while the file still holds the
 *  text it was made from, so a save landing meanwhile is never replaced; the next pass starts from
 *  that save. `read` returns null for no file and undefined for a file to leave alone; `next`
 *  returns undefined when there is nothing to change. The result is
 *  readable only by this host's user unless `mode` names the mode to keep. */
async function replaceWhileUnchanged(
  target: string,
  read: () => Promise<string | null | undefined>,
  next: (current: string | null) => string | null | undefined,
  { prepare, mode }: { prepare?: () => Promise<void>; mode?: () => FileMode | undefined } = {}
): Promise<boolean> {
  for (let pass = 0; pass < UPDATE_PASSES; pass++) {
    const current = await read()
    if (current === undefined) {
      return false
    }
    // Rewritten even when equal, so a file made readable by others again goes back to 0600.
    const content = next(current)
    if (content === undefined) {
      return true
    }
    await prepare?.()
    if (await publishIfUnchanged(target, current, content, read, mode?.())) {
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
  content: string | null,
  read: () => Promise<string | null | undefined> = () => readIfPresent(target),
  mode?: FileMode
): Promise<boolean> {
  const unchanged = async (): Promise<boolean> => (await read()) === expected
  if (content === null) {
    if (!(await unchanged())) {
      return false
    }
    await rm(target, { force: true })
    return true
  }
  if (!(await unchanged())) {
    return false
  }
  const staged = `${target}.${randomUUID()}`
  try {
    await writeFile(staged, content, { mode: 0o600 })
    // Apply the original mode exactly (including bits masked by umask) before publishing.
    if (mode !== undefined) {
      await restoreFileMode(staged, mode)
    }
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
