// A bot's home as one file: the files' bytes, then an index of them, then the index's length. Nothing is
// read or written through a link, so nothing outside the home comes along or is touched.
import { createHash } from 'node:crypto'
import { mkdir, readlink, symlink } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { CHAT_MOVE_LIMIT, type ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { lstat, open, readdir } from '../../filesystem/asar-transparent-fs'
import { readFileHandleBytes } from '../../filesystem/local-file-io/local-regular-file-read'
import { isWindowsUnusableEntryName, usesWindowsPaths } from '../../filesystem/windows-entry-name'
import { NATIVE_CHAT_VISUAL_OPEN_FLAGS } from '../../native-chat/conversation-files/native-chat-visual-file-read'

const PIECE = 1024 * 1024
const size = z.number().int().nonnegative()
/** Who may read it: what was only its owner's stays so. */
const mode = z.number().int().min(0).max(0o777)
const Index = lazyZodSchema(() =>
  z.strictObject({
    folders: z.array(z.strictObject({ path: z.string(), mode })),
    files: z.array(z.strictObject({ path: z.string(), mode, size, mtime: size })),
    links: z.array(z.strictObject({ path: z.string(), to: z.string() }))
  })
)
type Index = z.infer<typeof Index>

/** Why a home can't come along: known before anything is sent. */
export class BotFolderRefused extends Error {
  constructor(
    readonly reason: 'size' | 'invalid',
    /** The largest folder in the home, or what can't be read there or is a link. */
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
const unreadable = unless(['ENOENT', 'EACCES', 'EPERM', 'ELOOP'])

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

/** `to` from the link's own folder by the shortest way, or null when it leads out of the home. */
function linkWithin(path: string, to: string): string | null {
  const from = posix.dirname(path)
  const at = posix.join(from, to)
  return posix.isAbsolute(to) || at === '..' || at.startsWith('../')
    ? null
    : posix.relative(from, at) || '.'
}

async function listHome(home: string, leave: (path: string) => void): Promise<Index> {
  const index: Index = { folders: [], files: [], links: [] }
  const walk = async (folder: string): Promise<void> => {
    const names = await readdir(join(home, folder)).catch(unreadable)
    if (!names) {
      return leave(folder)
    }
    for (const name of names) {
      const path = posix.join(folder, name)
      const at = join(home, path)
      const stat = await lstat(at).catch(unreadable)
      if (stat?.isDirectory()) {
        index.folders.push({ path, mode: stat.mode & 0o777 })
        await walk(path)
      } else if (stat?.isFile()) {
        const mtime = Math.max(0, Math.trunc(stat.mtimeMs))
        index.files.push({ path, mode: stat.mode & 0o777, size: stat.size, mtime })
      } else {
        const target = stat?.isSymbolicLink() && path !== 'memory' ? await readlink(at) : null
        const inHome = target && relative(join(home, folder), resolve(home, folder, target))
        // Absolute: on another drive.
        const to =
          target === null || isAbsolute(inHome!)
            ? null
            : linkWithin(path, (inHome || '.').replaceAll(sep, '/'))
        if (to === null) {
          leave(path)
        } else {
          index.links.push({ path, to })
        }
      }
    }
  }
  await walk('.')
  return index
}

function refuseTooLarge({ files }: Index): void {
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

/** Packs the home into the new file `to`. */
export async function packBotFolder(
  home: string,
  to: string
): Promise<Omit<ChatMoveFile, 'id'> & { leftOut: string[] }> {
  const { paths: leftOut, leave } = leftOutOf()
  const index = await listHome(home, leave)
  refuseTooLarge(index)
  const files: Index['files'] = []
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
      const input = await open(join(home, file.path), NATIVE_CHAT_VISUAL_OPEN_FLAGS).catch(
        unreadable
      )
      if (!input) {
        leave(file.path)
        continue
      }
      const start = byteLength
      for await (const bytes of input.createReadStream()) {
        await append(bytes)
      }
      files.push({ ...file, size: byteLength - start })
    }
    const text = Buffer.from(JSON.stringify({ ...index, files }))
    const length = Buffer.alloc(4)
    length.writeUInt32LE(text.length)
    await append(text)
    await append(length)
    await output.sync()
  } finally {
    await output.close()
  }
  return { byteLength, sha256: hash.digest('hex'), leftOut }
}

function check(value: unknown): asserts value {
  if (!value) {
    throw new Error('bot_move_folder_damaged')
  }
}

/** Unpacks a received home, whose sum is checked, into the new folder `to`. Returns what this computer can't
 *  have: names of another system, two that are one here, links it doesn't let Orca make. */
export async function unpackBotFolder(
  from: string,
  { byteLength }: ChatMoveFile,
  to: string
): Promise<string[]> {
  const { paths: leftOut, leave } = leftOutOf()
  const input = await open(from, 'r')
  const read = async (at: number, size: number) => {
    const bytes = await readFileHandleBytes(input, at, size)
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
    if ((usesWindowsPaths() && path.includes('\\')) || isWindowsUnusableEntryName(at)) {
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
    await mkdir(to)
    for (const { path, mode } of index.folders) {
      const at = placeOf(path)
      if (at) {
        // One that differs only in case is the same folder on some computers.
        await mkdir(at, { mode: mode | 0o700 }).catch(unless(['EEXIST']))
      }
      folders.set(path, at !== null)
    }
    let offset = 0
    for (const { path, mode, size, mtime } of index.files) {
      const start = offset
      offset += size
      const at = placeOf(path)
      const output = at && (await open(at, 'wx', mode | 0o600).catch(unless(['EEXIST'])))
      if (output) {
        try {
          for (let done = start; done < offset; done += PIECE) {
            await output.writeFile(await read(done, Math.min(PIECE, offset - done)))
          }
          await output.utimes(new Date(mtime), new Date(mtime))
          await output.sync()
        } finally {
          await output.close()
        }
      } else if (at) {
        leave(path)
      }
    }
    check(offset === indexAt)
    for (const { path, to: target } of index.links) {
      const at = placeOf(path)
      check(linkWithin(path, target) === target)
      // Windows lets only some people make links.
      const made = at && (await symlink(target, at).then(() => true, unless(['EEXIST', 'EPERM'])))
      if (at && !made) {
        leave(path)
      }
    }
    return leftOut
  } finally {
    await input.close()
  }
}
