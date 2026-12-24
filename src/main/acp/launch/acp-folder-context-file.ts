import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { splitPathSegments } from '../../../shared/file-access/cross-platform-path'
import { normalizeEol } from '../../../shared/text/normalize-eol'
import { assertFolderPathReal, isFolderPathReal } from '../../filesystem/real-folder-under-root'
import { BLOCK_END, BLOCK_START, header } from './acp-folder-context-markers'
import { VIBE_AGENT_NAME, vibeOwnedRange } from './acp-folder-context-file-vibe'
import { orcaBlockRange, readableBlock, readUtf8 } from './acp-folder-context-readable'
import {
  blockRestore,
  type ContextFile,
  PRIVATE_MODE,
  restoreLine,
  userMode,
  withoutRestoreLines
} from './acp-folder-context-restore'

/** The text with orca markers stripped (the agent would read them as its own), and the block
 *  Orca writes for it with the markers included. */
function orcaTextAndBlock(rawText: string): { text: string; block: string } {
  const text = rawText.replace(/<!--\s*orca:(begin|end|restore)\b[^>]*-->/g, '')
  return { text, block: `${BLOCK_START}\n${text}\n${BLOCK_END}` }
}

/** Orca's own file is replaced whole — for Mistral Vibe only its owned header+block range is;
 *  a file the user wrote keeps their text and gets Orca's block, whose restore line records the
 *  mode and missing final newline that taking it out must give back. */
function withOrcaText(file: ContextFile | null, rawText: string, agentName: string): string {
  const { text, block: bare } = orcaTextAndBlock(rawText)
  const existing = file?.text ?? null
  if (agentName === VIBE_AGENT_NAME) {
    if (existing === null) {
      return `${header(VIBE_AGENT_NAME)}\n\n${bare}\n`
    }
    const owned = vibeOwnedRange(existing)
    if (owned) {
      // Only trailing whitespace can follow the owned range, so this keeps it byte-for-byte.
      return `${header(VIBE_AGENT_NAME)}\n\n${bare}${existing.slice(owned.end)}`
    }
  } else if (existing === null || existing.startsWith(header(agentName))) {
    return `${header(agentName)}\n\n${text}\n`
  }
  const range = orcaBlockRange(existing)
  const held = range ? blockRestore(existing.slice(range.start, range.end)) : null
  const noFinalNewline = held?.noFinalNewline ?? (existing !== '' && !existing.endsWith('\n'))
  const restore = {
    mode: userMode(file?.mode ?? PRIVATE_MODE) ?? held?.mode ?? null,
    noFinalNewline
  }
  const block = bare.replace(/^.*\n/, (begin) => begin + restoreLine(restore))
  if (range) {
    return existing.slice(0, range.start) + block + existing.slice(range.end)
  }
  // The user's bytes stay as they were; removal takes back exactly what was added here.
  return `${existing}${noFinalNewline ? '\n' : ''}\n${block}\n`
}

/** The context path must stay inside the chat folder; callers pass constants. */
function assertInsideFolder(path: string): void {
  if (isAbsolute(path) || splitPathSegments(path).some((segment) => segment === '..')) {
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
      const content = await readContextFile(target, info.mode)
      // The file may have been swapped for a link between the two reads; never embed its target.
      const recheck = await lstat(target).catch(() => null)
      return content !== undefined && recheck !== null && !recheck.isSymbolicLink()
        ? content
        : undefined
    },
    (existing) => ({ text: withOrcaText(existing, text, agentName), mode: PRIVATE_MODE }),
    () => assertFolderPathReal(realCwd, path)
  )
  return result
}

async function readContextFile(target: string, mode: number): Promise<ContextFile | undefined> {
  const text = await readUtf8(target).catch(() => undefined)
  return text === undefined ? undefined : { text, mode }
}

/** Takes Orca's text back out of `cwd`'s `path`: deletes a file Orca wrote for `agentName`, or
 *  removes only Orca's block from a file the user wrote, giving it back its bytes and mode. A save
 *  that dropped the block gets `modeBefore`. A symlink, or a file that cannot be read as UTF-8,
 *  stays. Resolves false when Orca's block is still readable afterwards (a save
 *  landed on every pass, or it sits behind a symlink), so a leftover is reported, not silent.
 *  With `placedText`, only the block this open placed is removed, so a pass that outlives its
 *  caller cannot strip a block a later open wrote in the meantime. */
export async function removeFolderContextFile(
  cwd: string,
  path: string,
  agentName: string,
  modeBefore?: number,
  placedText?: string
): Promise<boolean> {
  return removeFolderContextFileResolved(
    await realpath(cwd).catch(() => resolve(cwd)),
    path,
    agentName,
    placedText,
    modeBefore
  )
}

/** Same, for a cwd already resolved with realpath, to skip the redundant resolution per open. */
export async function removeFolderContextFileResolved(
  realCwd: string,
  path: string,
  agentName: string,
  placedText?: string,
  modeBefore?: number
): Promise<boolean> {
  assertInsideFolder(path)
  // Normalized like the file side, so instruction text carrying its own CRs still matches.
  const placedBlock =
    placedText === undefined ? undefined : normalizeEol(orcaTextAndBlock(placedText).block)
  const target = join(realCwd, path)
  await replaceWhileUnchanged(
    target,
    async () => {
      const info = await lstat(target).catch(() => null)
      return info?.isFile() ? readContextFile(target, info.mode) : undefined
    },
    (existing) =>
      existing === null ? undefined : withoutOrcaText(existing, agentName, placedBlock, modeBefore),
    () => assertFolderPathReal(realCwd, path)
  )
  return !(await readableBlock(target, agentName, placedBlock))
}

/** Orca's own file goes whole (null). From a file the user wrote only Orca's block goes, with the
 *  line break after it and the one blank line Orca put before it, so the user's bytes and mode
 *  come back; with no block only the mode may need putting back. Undefined when there is nothing
 *  to do. With `placedBlock`, only a matching block counts as Orca's — a block another open
 *  placed is left alone. */
function withoutOrcaText(
  file: ContextFile,
  agentName: string,
  placedBlock?: string,
  modeBefore = PRIVATE_MODE
): ContextFile | null | undefined {
  const existing = file.text
  if (agentName === VIBE_AGENT_NAME) {
    const owned = vibeOwnedRange(existing)
    if (
      owned &&
      (placedBlock === undefined ||
        normalizeEol(existing.slice(0, owned.end)) ===
          `${header(VIBE_AGENT_NAME)}\n\n${placedBlock}`)
    ) {
      // Remove the header+block; delete the file when only whitespace follows it.
      const rest = existing.slice(owned.end)
      const newline = /^\r?\n/.exec(rest)?.[0].length ?? 0
      const remainder = rest.slice(newline)
      return remainder.trim() === '' ? null : { text: remainder, mode: PRIVATE_MODE }
    }
  } else if (existing.startsWith(header(agentName))) {
    return placedBlock === undefined ? null : undefined
  }
  const range = orcaBlockRange(existing)
  if (!range) {
    const mode = userMode(file.mode) === null ? userMode(modeBefore) : null
    return mode === null ? undefined : { text: existing, mode }
  }
  if (
    placedBlock !== undefined &&
    withoutRestoreLines(normalizeEol(existing.slice(range.start, range.end))) !== placedBlock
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
 *  returns undefined when there is nothing to change; `beforePublish` runs right before each
 *  publish, so a folder swapped for a symlink meanwhile is caught. Resolves 'published' when a pass
 *  published, 'untouched' when the file was left alone or had nothing to change, 'raced' when
 *  every pass lost to a concurrent saver. The result is readable only by this host's user, since
 *  it carries the bot's instructions. */
async function replaceWhileUnchanged(
  target: string,
  read: () => Promise<ContextFile | null | undefined>,
  next: (current: ContextFile | null) => ContextFile | null | undefined,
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
    if (await publishIfUnchanged(target, current?.text ?? null, content)) {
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
