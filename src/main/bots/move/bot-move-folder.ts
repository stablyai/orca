// A bot's home as one file: the files' bytes, then an index of them with the bot's records, then the
// index's length. Nothing is read or written through a link, so nothing outside the home comes along or is
// touched. The bot rests by then; a file somebody else adds in the seconds it takes to pack may stay behind
// unnamed.
import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import {
  chmod,
  link,
  mkdir,
  readFile,
  readlink,
  realpath,
  symlink,
  writeFile
} from 'node:fs/promises'
import { basename, join, posix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { CHAT_MOVE_LIMIT, type ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import { BOT_AGENT_SKILLS_FOLDERS, BOT_OWN_SKILLS_FOLDER } from '#shared/bots/sharing/bot-package'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { lstat, open, readdir } from '../../filesystem/asar-transparent-fs'
import { readFileHandleBytes } from '../../filesystem/local-file-io/local-regular-file-read'
import { isWindowsUnusableEntryName, usesWindowsPaths } from '../../filesystem/windows-entry-name'
import { botOwnSkillFolders } from '../skills/bot-own-skills'
import { linksTo } from '../skills/bot-own-skills-dir-link'
import { NATIVE_CHAT_VISUAL_OPEN_FLAGS } from '../../native-chat/conversation-files/native-chat-visual-file-read'

const PIECE = 1024 * 1024
const Index = lazyZodSchema(() => {
  const size = z.number().int().nonnegative()
  // Who may read it: what was only its owner's stays so.
  const mode = z.number().int().min(0).max(0o777)
  return z.strictObject({
    folders: z.array(z.strictObject({ path: z.string(), mode })),
    files: z.array(
      z.strictObject({
        path: z.string(),
        mode,
        size,
        mtime: size,
        /** As in the copy `base`, so its bytes are not here, only their sum. */
        same: z.string().optional()
      })
    ),
    links: z.array(z.strictObject({ path: z.string(), to: z.string() })),
    records: z.unknown(),
    /** What is read at SOUL.md and MEMORY.md, by way of any link. */
    sums: z.record(z.string(), z.string()),
    base: z.number().int().positive().optional()
  })
})
type Index = z.infer<typeof Index>

/** Why a home can't come along: known before anything is sent. */
export class BotFolderRefused extends Error {
  constructor(
    /** changed: it can be tried again. absent: without this file the bot would be another one. */
    readonly reason: 'size' | 'invalid' | 'changed' | 'needs-update' | 'absent' | 'unreadable',
    /** The largest folder in the home, or what can't be read there, is a link, or changed. */
    readonly path: string
  ) {
    super(`bot_move_folder_${reason}`)
  }
}

const unless = (codes: string[]) => (error: unknown) => {
  if (codes.includes(errnoCodeOrUnknown(error))) {
    return null
  }
  throw error
}
const unreadable = unless(['ENOENT', 'ENOTDIR', 'EINVAL', 'EACCES', 'EPERM', 'ELOOP'])

/** Without these the bot would be another one. */
const NEEDED = ['SOUL.md', 'MEMORY.md', 'bot.json']

/** Orca writes these in the home, so nobody misses them where they don't come along. */
const ORCAS_OWN = ['AGENTS.md', 'CLAUDE.md', 'import', 'webhook-calls']

/** What can't come along, by its path in the home. */
function leftOutOf() {
  const paths: string[] = []
  const leave = (path: string) => {
    // Without these the bot would be another one.
    if (['.', 'SOUL.md', 'MEMORY.md', 'memory'].includes(path)) {
      throw new BotFolderRefused('invalid', path)
    }
    paths.push(path)
  }
  return { paths, leave }
}

/** A link that says by its words alone that it stays in its folder. */
const isPlainLink = (to: string): boolean => !posix.isAbsolute(to) && !to.split('/').includes('..')

/** A link Orca keeps from an agent's folder to the bot's skills, or to one of them under its own name. It
 *  makes these again wherever the bot is (linkBotOwnSkills). */
async function isOwnSkillsLink(home: string, path: string): Promise<boolean> {
  const folder = Object.values(BOT_AGENT_SKILLS_FOLDERS).find(
    (each) => path === each || posix.dirname(path) === each
  )
  if (!folder) {
    return false
  }
  if (path !== folder) {
    const own = (await botOwnSkillFolders(home)).map((skill) => basename(skill))
    if (!own.includes(posix.basename(path))) {
      return false
    }
  }
  const skills = join(BOT_OWN_SKILLS_FOLDER, path.slice(folder.length))
  const links = [home, await realpath(home)].map((each) =>
    linksTo(join(home, path), join(each, skills), process.platform)
  )
  return (await Promise.all(links)).includes(true)
}

const modeOf = (stat: Stats): number => stat.mode & 0o777
const isSameFile = (a: Stats, b: Stats): boolean =>
  a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs

/** What a copy of the home held, for the next one. */
export type PackedHome = {
  copy: number
  files: ReadonlyMap<string, { stat: Stats; sha256: string }>
  at: number
  /** Its folders and links by path, and the bot's records. */
  rest: Pick<Index, 'folders' | 'links' | 'records'>
  /** What it couldn't hold, by path. */
  leftOut: readonly string[]
}
/** An earlier copy, unpacked at `home`. */
export type UnpackedHome = { copy: number; home: string }

// A file changed this shortly before it was listed can change again and keep the same times.
const UNSURE_MS = 2_000
const SAVED_MS = 1_000

/** Where a path leads through the links that come along: one that is left behind ends it. */
function endOf(path: string, links: Index['links']): string {
  let at = path
  for (let hops = 0; hops < 40; hops++) {
    const by = links.find((each) => at === each.path || at.startsWith(`${each.path}/`))
    if (!by) {
      return at
    }
    at = posix.join(posix.dirname(by.path), by.to, at.slice(by.path.length))
  }
  return at
}

async function listHome(
  home: string,
  leave: (path: string) => void,
  /** Only these of the home come along. */
  only?: readonly string[]
) {
  const index: Pick<Index, 'folders' | 'files' | 'links'> = { folders: [], files: [], links: [] }
  const listed = new Map<string, Stats>()
  const walk = async (folder: string): Promise<void> => {
    const names = await readdir(join(home, folder)).catch(unreadable)
    if (!names) {
      return leave(folder)
    }
    for (const name of names) {
      const path = posix.join(folder, name)
      if (only && folder === '.' && !only.includes(name)) {
        if (!name.startsWith('.') && !ORCAS_OWN.includes(name)) {
          leave(path)
        }
        continue
      }
      const at = join(home, path)
      const stat = await lstat(at).catch(unreadable)
      if (!stat && NEEDED.includes(path)) {
        // Taken away since the folder was read: told below.
        continue
      }
      if (stat?.isDirectory()) {
        index.folders.push({ path, mode: modeOf(stat) })
        await walk(path)
      } else if (stat?.isFile()) {
        listed.set(path, stat)
        const mtime = Math.max(0, Math.trunc(stat.mtimeMs))
        index.files.push({ path, mode: modeOf(stat), size: stat.size, mtime })
      } else {
        const to = stat?.isSymbolicLink() ? await readlink(at).catch(unreadable) : null
        if (to !== null && (await isOwnSkillsLink(home, path))) {
          continue
        }
        if (to !== null && path !== 'memory' && !usesWindowsPaths() && isPlainLink(to)) {
          index.links.push({ path, to })
        } else {
          leave(path)
        }
      }
    }
  }
  if (!(await lstat(home)).isDirectory()) {
    leave('.')
  }
  await walk('.')
  /** By each needed file, the one that is read for it. */
  const needed = new Map<string, string>()
  for (const path of NEEDED) {
    const end = endOf(path, index.links)
    // A link may spell it otherwise where that is the same file.
    const stat = listed.has(end) ? null : await lstat(join(home, end)).catch(unreadable)
    const spelled =
      stat && [...listed].find(([, each]) => each.dev === stat.dev && each.ino === stat.ino)?.[0]
    if (listed.has(spelled ?? end)) {
      needed.set(path, spelled ?? end)
    }
  }
  const missing = NEEDED.find((path) => !needed.has(path))
  if (missing) {
    // Some programs take a file away for a moment while they save it.
    await delay(SAVED_MS)
    const end = endOf(missing, index.links)
    const there = await lstat(join(home, end)).catch(unreadable)
    const comes = !only || only.includes(end.split('/')[0])
    const reason = !there ? 'absent' : there.isFile() && comes ? 'changed' : 'invalid'
    throw new BotFolderRefused(reason, missing)
  }
  return { index, listed, needed }
}

function refuseTooLarge({ files }: Pick<Index, 'files'>): void {
  const sizes = new Map<string, number>()
  let total = 0
  for (const file of files) {
    const top = file.path.includes('/') ? file.path.split('/')[0] : '.'
    sizes.set(top, (sizes.get(top) ?? 0) + file.size)
    total += file.size
  }
  if (total > CHAT_MOVE_LIMIT) {
    const [[largest]] = [...sizes].sort(([, a], [, b]) => b - a)
    throw new BotFolderRefused('size', largest)
  }
}

/** Packs the home into the new file `to`, with the bot's records (bot-move-records.ts). Files that are
 *  surely as in `base` are only named. */
export async function packBotFolder(
  home: string,
  to: string,
  records: unknown,
  base?: PackedHome,
  only?: readonly string[]
): Promise<Omit<ChatMoveFile, 'id'> & { leftOut: string[]; packed: Omit<PackedHome, 'copy'> }> {
  const at = Date.now()
  const { paths: leftOut, leave } = leftOutOf()
  const { index, listed, needed } = await listHome(home, leave, only)
  const isNeeded = new Set([...NEEDED, ...needed.values()])
  refuseTooLarge(index)
  const files: Index['files'] = []
  const packed = new Map<string, { stat: Stats; sha256: string }>()
  const hash = createHash('sha256')
  let byteLength = 0
  const output = await open(to, 'wx', 0o600)
  const append = async (bytes: Buffer) => {
    byteLength += bytes.length
    if (byteLength > CHAT_MOVE_LIMIT) {
      throw new BotFolderRefused('size', '.')
    }
    hash.update(bytes)
    await output.writeFile(bytes)
  }
  try {
    for (const file of index.files) {
      const before = listed.get(file.path)!
      const earlier = base?.files.get(file.path)
      if (base && earlier && isSurelySame(base, earlier, before)) {
        // Saved since the list was made.
        const now = await lstat(join(home, file.path)).catch(unreadable)
        if (!now || !isSameFile(before, now)) {
          throw new BotFolderRefused('changed', file.path)
        }
        files.push({ ...file, same: earlier.sha256 })
        packed.set(file.path, earlier)
        continue
      }
      const input = await open(join(home, file.path), NATIVE_CHAT_VISUAL_OPEN_FLAGS).catch(
        (error: unknown) => {
          if (isNeeded.has(file.path) && errnoCodeOrUnknown(error) === 'ENOENT') {
            throw new BotFolderRefused('changed', file.path)
          }
          if (['EACCES', 'EPERM'].includes(errnoCodeOrUnknown(error))) {
            // Only its owner can change that, and every comparison would find it changed.
            throw new BotFolderRefused('unreadable', file.path)
          }
          return unreadable(error)
        }
      )
      if (!input) {
        leave(file.path)
        continue
      }
      const sum = createHash('sha256')
      try {
        const isAsListed = async () => isSameFile(before, await input.stat())
        let isSame = await isAsListed()
        for await (const bytes of isSame ? input.createReadStream({ autoClose: false }) : []) {
          sum.update(bytes)
          await append(bytes)
        }
        isSame &&= await isAsListed()
        if (!isSame) {
          throw new BotFolderRefused('changed', file.path)
        }
      } finally {
        await input.close()
      }
      files.push(file)
      packed.set(file.path, { stat: before, sha256: sum.digest('hex') })
    }
    const sums = Object.fromEntries(
      NEEDED.filter((path) => path !== 'bot.json').map((path) => {
        const sum = packed.get(needed.get(path)!)?.sha256
        if (sum === undefined) {
          throw new BotFolderRefused('invalid', path)
        }
        return [path, sum]
      })
    )
    const text = Buffer.from(JSON.stringify({ ...index, files, records, sums, base: base?.copy }))
    const length = Buffer.alloc(4)
    length.writeUInt32LE(text.length)
    await append(text)
    await append(length)
    await output.sync()
  } finally {
    await output.close()
  }
  return {
    byteLength,
    sha256: hash.digest('hex'),
    leftOut,
    packed: { files: packed, at, rest: { ...index, records }, leftOut }
  }
}

const isSurelySame = (
  base: Pick<PackedHome, 'at'>,
  earlier: { stat: Stats } | undefined,
  now: Stats
): boolean =>
  earlier !== undefined &&
  isSameFile(earlier.stat, now) &&
  earlier.stat.ctimeMs < base.at - UNSURE_MS

/** What of the home and the records is no longer as in `base`: their paths, and the records' names. */
export async function changedSinceCopy(
  home: string,
  records: object,
  base: Omit<PackedHome, 'copy'>,
  only?: readonly string[]
): Promise<{ files: string[]; records: string[] }> {
  const changed = new Set<string>()
  // What no copy can hold is news only once.
  const { index, listed } = await listHome(
    home,
    (path) => void (base.leftOut.includes(path) || changed.add(path)),
    only
  )
  for (const path of base.files.keys()) {
    if (!listed.has(path)) {
      changed.add(path)
    }
  }
  for (const [path, stat] of listed) {
    const earlier = base.files.get(path)
    if (!isSurelySame(base, earlier, stat)) {
      const input = await open(join(home, path), NATIVE_CHAT_VISUAL_OPEN_FLAGS).catch(unreadable)
      const sum = createHash('sha256')
      try {
        for await (const bytes of input?.createReadStream({ autoClose: false }) ?? []) {
          sum.update(bytes)
        }
      } finally {
        await input?.close()
      }
      if (sum.digest('hex') !== earlier?.sha256 || modeOf(earlier.stat) !== modeOf(stat)) {
        changed.add(path)
      }
    }
  }
  const named = ({ folders, links }: Pick<Index, 'folders' | 'links'>) =>
    new Map([...folders, ...links].map((entry) => [entry.path, JSON.stringify(entry)]))
  const [before, now] = [named(base.rest), named(index)]
  for (const path of new Set([...before.keys(), ...now.keys()])) {
    if (before.get(path) !== now.get(path)) {
      changed.add(path)
    }
  }
  const then = new Map(Object.entries(base.rest.records ?? {}))
  return {
    files: [...changed].toSorted(),
    records: Object.entries(records).flatMap(([name, value]) =>
      JSON.stringify(value) === JSON.stringify(then.get(name)) ? [] : [name]
    )
  }
}

function check(value: unknown): asserts value {
  if (!value) {
    throw new Error('bot_move_folder_damaged')
  }
}

/** A file of the earlier copy. */
async function keptFile(
  earlier: UnpackedHome | undefined,
  path: string,
  size: number
): Promise<FileHandle> {
  const file =
    earlier &&
    (await open(join(earlier.home, path), NATIVE_CHAT_VISUAL_OPEN_FLAGS).catch(unreadable))
  if (!file || (await file.stat()).size !== size) {
    await file?.close()
    throw new BotFolderRefused('changed', path)
  }
  return file
}

/** Gives a file of the earlier copy its place in this one. Written again, each would take milliseconds to get
 *  to the disk, and the bot rests meanwhile. Null where its name is taken, false where nothing can be linked. */
const linkKept = (from: string, at: string): Promise<boolean | null> =>
  link(from, at).then(
    () => true,
    (error: unknown) => (errnoCodeOrUnknown(error) === 'EEXIST' ? null : false)
  )

/** Names that are one here, or a link that couldn't be made, can lead one of them to another file. */
async function checkSums(home: string, sums: Index['sums']): Promise<void> {
  for (const [path, sum] of Object.entries(sums)) {
    check(NEEDED.includes(path))
    const text = await readFile(join(home, path)).catch(unreadable)
    if (!text || createHash('sha256').update(text).digest('hex') !== sum) {
      throw new BotFolderRefused('invalid', path)
    }
  }
}

/** Unpacks a received home, whose sum its last piece checked, into the new folder `to`, and its records into
 *  the file `records`. Returns what this computer can't have: names of another system, a second one that is
 *  the same here, and links on Windows. */
export async function unpackBotFolder(
  from: string,
  { byteLength }: ChatMoveFile,
  to: string,
  records: string,
  earlier?: UnpackedHome,
  /** Refuses what there is no room for: also the files that only the earlier copy has are written again. */
  assertRoom?: (needs: { path: string; bytes: number }[]) => Promise<void>
): Promise<string[]> {
  const { paths: leftOut, leave } = leftOutOf()
  const input = await open(from, 'r')
  const read = async (at: number, size: number, from: FileHandle = input) => {
    const bytes = await readFileHandleBytes(from, at, size)
    check(bytes.length === size)
    return bytes
  }
  // Real folders made here, so nothing below is written through a link; those come last.
  const folders = new Map([['.', true]])
  const placeOf = (path: string): string | null => {
    const parts = path.split('/')
    check(!path.includes('\0') && !parts.some((part) => ['', '.', '..'].includes(part)))
    const at = join(to, path)
    const inFolder = folders.get(posix.dirname(path))
    check(inFolder !== undefined)
    if (!inFolder) {
      return null
    }
    if ((usesWindowsPaths() && /[\\\p{Cc}]/u.test(path)) || isWindowsUnusableEntryName(at)) {
      leave(path)
      return null
    }
    return at
  }
  try {
    const end = byteLength - 4
    check(end > 0 && (await input.stat()).size === byteLength)
    const indexAt = end - (await read(end, 4)).readUInt32LE()
    check(indexAt >= 0)
    const index = Index.parse(JSON.parse((await read(indexAt, end - indexAt)).toString()))
    if (index.base !== undefined && index.base !== earlier?.copy) {
      throw new BotFolderRefused('changed', '.')
    }
    const bytes = index.files.reduce((sum, { size }) => sum + size, end - indexAt)
    await assertRoom?.([{ path: to, bytes }])
    await mkdir(to, { mode: 0o700 })
    for (const { path, mode } of index.folders) {
      const at = placeOf(path)
      const made =
        at && (await mkdir(at, { mode: mode | 0o700 }).then(() => true, unless(['EEXIST'])))
      if (at && !made) {
        leave(path)
      }
      if (at && made) {
        // This program's own mask took some of it away.
        await chmod(at, mode | 0o700)
      }
      folders.set(path, made === true)
    }
    let offset = 0
    for (const { path, mode, size, mtime, same } of index.files) {
      const start = same === undefined ? offset : 0
      offset += same === undefined ? size : 0
      const at = placeOf(path)
      const linked = at && same !== undefined && (await linkKept(join(earlier!.home, path), at))
      const output =
        at && linked === false && (await open(at, 'wx', mode | 0o600).catch(unless(['EEXIST'])))
      if (at && (linked || output)) {
        let kept: FileHandle | undefined
        try {
          kept = same === undefined ? same : await keptFile(earlier, path, size)
          const sum = createHash('sha256')
          for (let done = 0; done < size; done += PIECE) {
            const bytes = await read(start + done, Math.min(PIECE, size - done), kept)
            sum.update(bytes)
            await (output && output.writeFile(bytes))
          }
          // Another file may have taken its name there, or it was changed: a whole copy is needed.
          if (same !== undefined && sum.digest('hex') !== same) {
            throw new BotFolderRefused('changed', path)
          }
          await (output && output.chmod(mode | 0o600))
          await (output && output.utimes(new Date(mtime), new Date(mtime)))
          await (output && output.sync())
        } finally {
          await (output && output.close())
          await kept?.close()
        }
      } else if (at) {
        leave(path)
      }
    }
    check(offset === indexAt)
    for (const { path, to: target } of index.links) {
      const at = placeOf(path)
      check(isPlainLink(target))
      const made =
        at &&
        !usesWindowsPaths() &&
        (await symlink(target, at).then(() => true, unless(['EEXIST'])))
      if (at && !made) {
        leave(path)
      }
    }
    await checkSums(to, index.sums)
    await writeFile(records, JSON.stringify(index.records ?? null), { flag: 'wx', mode: 0o600 })
    return leftOut
  } finally {
    await input.close()
  }
}
