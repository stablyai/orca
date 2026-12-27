import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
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
const PRIVATE_MODE = 0o600

type ContextFile = { text: string; mode: number }
type Restore = { mode: number | null; noFinalNewline: boolean }

/** First line of a block: what taking it out must put back, kept in the file so a crash can't lose it. */
const RESTORE_LINE =
  /^<!-- orca:begin -->\r?\n<!-- orca:restore(?: mode=([4-7][0-7]{2}))?( no-final-newline)? -->\r?\n/

function blockRestore(block: string): Restore {
  const found = RESTORE_LINE.exec(block)
  return {
    mode: found?.[1] ? Number.parseInt(found[1], 8) : null,
    noFinalNewline: found?.[2] !== undefined
  }
}

function restoreLine({ mode, noFinalNewline }: Restore): string {
  const fields = `${mode === null ? '' : ` mode=${mode.toString(8)}`}${noFinalNewline ? ' no-final-newline' : ''}`
  return fields ? `<!-- orca:restore${fields} -->\n` : ''
}

/** The mode someone else gave the file; null for Orca's own, and on Windows, which has none. */
function userMode(mode: number): number | null {
  const bits = mode & 0o777
  return process.platform === 'win32' || bits === PRIVATE_MODE || !(bits & 0o400) ? null : bits
}

/** Orca's own file is replaced whole; a file the user wrote keeps their text and gets Orca's block. */
function withOrcaText(file: ContextFile | null, rawText: string, agentName: string): string {
  const text = rawText.replace(/<!--\s*orca:(begin|end|restore)\b[^>]*-->/g, '')
  if (file === null || file.text.startsWith(header(agentName))) {
    return `${header(agentName)}\n\n${text}\n`
  }
  const existing = file.text
  const range = orcaBlockRange(existing)
  const held = range ? blockRestore(existing.slice(range.start, range.end)) : null
  const noFinalNewline = held?.noFinalNewline ?? (existing !== '' && !existing.endsWith('\n'))
  const restore = { mode: userMode(file.mode) ?? held?.mode ?? null, noFinalNewline }
  const block = `${BLOCK_START}\n${restoreLine(restore)}${text}\n${BLOCK_END}`
  if (range) {
    return existing.slice(0, range.start) + block + existing.slice(range.end)
  }
  return `${existing}${noFinalNewline ? '\n' : ''}\n${block}\n`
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
): Promise<boolean> {
  const realCwd = await realpath(cwd).catch(() => cwd)
  const folders = dirname(path)
    .split(/[\\/]/)
    .filter((segment) => segment && segment !== '.')
  // A linked folder on the way would carry the bot's instructions somewhere else.
  if ((await realFolderUnderRoot(cwd, realCwd, folders)) === 'other') {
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
      return info.isSymbolicLink() ? undefined : readContextFile(target, info.mode)
    },
    (existing) => ({ text: withOrcaText(existing, text, agentName), mode: PRIVATE_MODE })
  )
}

/** Whether `cwd`'s `path` still carries Orca's text for `agentName`: Orca's own file or an Orca block. */
export async function folderContextFileHasOrcaText(
  cwd: string,
  path: string,
  agentName: string
): Promise<boolean> {
  const target = join(await realpath(cwd).catch(() => cwd), path)
  // A non-fatal decode: the ASCII markers stay readable even when the user's text is not UTF-8.
  // A transient read error gets a quick retry; when every read fails, the error propagates so an
  // unverified file never reads as "no Orca text".
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const raw = await readFile(target, 'utf-8')
      const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
      return text.startsWith(header(agentName)) || orcaBlockRange(text) !== null
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      lastError = error
    }
  }
  throw lastError
}

async function readContextFile(target: string, mode: number): Promise<ContextFile | undefined> {
  const text = await readUtf8(target).catch(() => undefined)
  return text === undefined ? undefined : { text, mode }
}

/** Takes Orca's text back out of `cwd`'s `path`: deletes a file Orca wrote for `agentName`, or
 *  removes only Orca's block from a file the user wrote, giving it back its bytes and mode. A save
 *  that dropped the block gets `modeBefore`. A symlink, or a file that cannot be read as UTF-8,
 *  stays. */
export async function removeFolderContextFile(
  cwd: string,
  path: string,
  agentName: string,
  modeBefore?: number
): Promise<void> {
  const target = join(await realpath(cwd).catch(() => cwd), path)
  await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      return info?.isFile() ? readContextFile(target, info.mode) : undefined
    },
    (existing) => (existing === null ? undefined : withoutOrcaText(existing, agentName, modeBefore))
  )
}

/** Orca's own file goes whole (null). From a file the user wrote only Orca's block goes, with the
 *  line break after it and the one blank line Orca put before it, so the user's bytes stay; with no
 *  block only the mode may need putting back. Undefined when there is nothing to do. */
function withoutOrcaText(
  file: ContextFile,
  agentName: string,
  modeBefore = PRIVATE_MODE
): ContextFile | null | undefined {
  const existing = file.text
  if (existing.startsWith(header(agentName))) {
    return null
  }
  const range = orcaBlockRange(existing)
  if (!range) {
    const mode = userMode(file.mode) === null ? userMode(modeBefore) : null
    return mode === null ? undefined : { text: existing, mode }
  }
  let start = range.start
  let end = range.end + (/^\r?\n/.exec(existing.slice(range.end))?.[0].length ?? 0)
  const blankBefore = /(?:^|\n)(\r?\n)$/.exec(existing.slice(0, start))
  const blankAfter = /^\r?\n/.exec(existing.slice(end))
  if (blankBefore && (end === existing.length || blankAfter)) {
    start -= blankBefore[1].length
  }
  const restore = blockRestore(existing.slice(range.start, range.end))
  const before = existing.slice(0, start)
  // Text the user added after the block needs the line break between them.
  const ownNewline = restore.noFinalNewline && end === existing.length
  return {
    text: (ownNewline ? before.replace(/\r?\n$/, '') : before) + existing.slice(end),
    mode: userMode(file.mode) ?? restore.mode ?? PRIVATE_MODE
  }
}

const UPDATE_PASSES = 3

/** Puts `next(current)` in place of `target` (null deletes it) only while the file still holds the
 *  text it was made from, so a save landing meanwhile is never replaced; the next pass starts from
 *  that save. `read` returns null for no file and undefined for a file to leave alone; `next`
 *  returns undefined when there is nothing to change. False when the file was left alone. */
async function replaceWhileUnchanged(
  target: string,
  read: () => Promise<ContextFile | null | undefined>,
  next: (current: ContextFile | null) => ContextFile | null | undefined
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
    if (await publishIfUnchanged(target, current?.text ?? null, content)) {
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
  content: ContextFile | null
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
    await writeFile(staged, content.text, { mode: PRIVATE_MODE })
    if (content.mode !== PRIVATE_MODE) {
      // Some mounts refuse modes; the text still goes back.
      await chmod(staged, content.mode).catch(() => undefined)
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
