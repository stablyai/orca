// A moved bot's package: a manifest naming, sizing and hashing every file, then the files, gzipped and
// sealed with AES-256-GCM under a fresh key. Streamed both ways, so a small machine never holds it in
// memory. The key and the sealed file's SHA-256 travel over the pairing channel, never with the file.
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { appendFile, lstat, mkdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { PassThrough, Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

export const BOT_MOVE_PACKAGE_MAGIC = Buffer.from('ORCAMV1\0', 'latin1')
export const BOT_MOVE_PACKAGE_IV_BYTES = 12
export const BOT_MOVE_PACKAGE_TAG_BYTES = 16
export const BOT_MOVE_PACKAGE_HEADER = Buffer.from('orca-bot-move\n', 'latin1')
const MAGIC = BOT_MOVE_PACKAGE_MAGIC
const IV_BYTES = BOT_MOVE_PACKAGE_IV_BYTES
const HEADER = BOT_MOVE_PACKAGE_HEADER
const KEY_BYTES = 32

/** Refused in v1: a typical bot is a few MiB, mostly transcripts. */
export const BOT_MOVE_PACKAGE_MAX_BYTES = 2 * 1024 * 1024 * 1024
export const BOT_MOVE_PACKAGE_MAX_FILES = 100_000
/** The manifest's JSON, on both sides: a pack that the reader would refuse never seals. */
export const BOT_MOVE_PACKAGE_MAX_MANIFEST_BYTES = 16 * 1024 * 1024

/** What each path carries; the first segment of a path names its role. */
export const BOT_MOVE_PACKAGE_ROLES = ['record', 'home', 'rows', 'chat', 'mail'] as const
export type BotMovePackageRole = (typeof BOT_MOVE_PACKAGE_ROLES)[number]

const SHA256 = /^[a-f0-9]{64}$/

const BotMovePackageFileSchema = lazyZodSchema(() =>
  z
    .object({
      path: z.string().min(1).max(1024),
      role: z.enum(BOT_MOVE_PACKAGE_ROLES),
      size: z.number().int().nonnegative(),
      sha256: z.string().regex(SHA256)
    })
    .strict()
)

export const BotMovePackageManifestSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(1),
      kind: z.literal('bot-move'),
      moveId: z.string().min(1).max(128),
      botName: z.string().min(1).max(200),
      createdAt: z.iso.datetime({ offset: true }),
      /** Each row store's schema version on the source; the target refuses one it doesn't run. */
      rowSchemas: z.record(z.string().min(1).max(64), z.number().int().nonnegative()),
      files: z.array(BotMovePackageFileSchema).max(BOT_MOVE_PACKAGE_MAX_FILES)
    })
    .strict()
)

export type BotMovePackageManifest = z.infer<typeof BotMovePackageManifestSchema>
export type BotMovePackageFile = z.infer<typeof BotMovePackageFileSchema>

export type BotMovePackageEntry = { path: string } & (
  | { sourcePath: string; bytes?: undefined }
  | { bytes: Uint8Array; sourcePath?: undefined }
)

export type BotMovePackageFailure =
  | 'bot-move-package-path'
  | 'bot-move-package-size-limit'
  | 'bot-move-package-changed'
  | 'bot-move-package-digest-mismatch'
  | 'bot-move-package-unreadable'
  | 'bot-move-package-file-mismatch'
  | 'bot-move-package-schema-mismatch'
  | 'bot-move-package-missing'
  | 'bot-move-package-destination-exists'

export class BotMovePackageError extends Error {
  constructor(readonly code: BotMovePackageFailure) {
    super(code)
  }
}

// What Windows can't create in a file name: its reserved characters (a colon also names a drive or
// a stream), its device names with any extension, and a name ending in a dot or a space.
const WINDOWS_UNSAFE_SEGMENT = /[<>:"|?*]|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$|[. ]$/i

/** A relative path made of plain segments, under one of the known roles, that every supported system
 *  can create. */
export function botMovePackageRoleOf(path: string): BotMovePackageRole | null {
  const segments = path.split('/')
  if (
    path.length > 1024 ||
    path.includes('\\') ||
    /\p{Cc}/u.test(path) ||
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        WINDOWS_UNSAFE_SEGMENT.test(segment)
    )
  ) {
    return null
  }
  const role = segments[0]
  if (role === 'record') {
    return segments.length === 1 ? null : 'record'
  }
  return BOT_MOVE_PACKAGE_ROLES.find((known) => known === role && segments.length > 1) ?? null
}

/** A carried row file's store: `rows/<store>.<ext>`; only the last extension comes off. */
export function botMovePackageRowStore(path: string): string {
  return (path.split('/')[1] ?? '').replace(/\.[^.]*$/, '')
}

/** Every rule a manifest meets on either side: known paths, each once as a case-folding,
 *  normalizing volume sees it, none both a file and a folder, every carried row store with its
 *  schema version, within limits. */
export function parseBotMovePackageManifest(value: unknown): BotMovePackageManifest {
  const parsed = BotMovePackageManifestSchema.safeParse(value)
  if (!parsed.success) {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  const seen = new Set<string>()
  let total = 0
  for (const file of parsed.data.files) {
    const folded = file.path.normalize('NFC').toLocaleLowerCase('en-US')
    if (botMovePackageRoleOf(file.path) !== file.role || seen.has(folded)) {
      throw new BotMovePackageError('bot-move-package-path')
    }
    if (
      file.role === 'rows' &&
      !Object.hasOwn(parsed.data.rowSchemas, botMovePackageRowStore(file.path))
    ) {
      throw new BotMovePackageError('bot-move-package-schema-mismatch')
    }
    seen.add(folded)
    total += file.size
  }
  for (const folded of seen) {
    const segments = folded.split('/')
    if (
      segments.slice(1, -1).some((_, index) => seen.has(segments.slice(0, index + 2).join('/')))
    ) {
      throw new BotMovePackageError('bot-move-package-path')
    }
  }
  if (total > BOT_MOVE_PACKAGE_MAX_BYTES) {
    throw new BotMovePackageError('bot-move-package-size-limit')
  }
  return parsed.data
}

export function newBotMovePackageKey(): string {
  return randomBytes(KEY_BYTES).toString('base64url')
}

export function botMovePackageKeyBytes(key: string): Buffer {
  const bytes = Buffer.from(key, 'base64url')
  if (bytes.length !== KEY_BYTES) {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  return bytes
}

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

async function describe(entry: BotMovePackageEntry): Promise<BotMovePackageFile> {
  const role = botMovePackageRoleOf(entry.path)
  if (!role) {
    throw new BotMovePackageError('bot-move-package-path')
  }
  if (entry.bytes) {
    return {
      path: entry.path,
      role,
      size: entry.bytes.length,
      sha256: createHash('sha256').update(entry.bytes).digest('hex')
    }
  }
  // A link is never followed: its target may sit outside the bot's home.
  const info = await lstat(entry.sourcePath).catch((error: unknown) => {
    throw isMissing(error) ? new BotMovePackageError('bot-move-package-changed') : error
  })
  if (!info.isFile()) {
    throw new BotMovePackageError('bot-move-package-path')
  }
  return { path: entry.path, role, size: info.size, sha256: await sha256OfFile(entry.sourcePath) }
}

/** Passes the bytes through and fails if they aren't exactly `file`: a source changed while packing. */
function checkedTo(file: BotMovePackageFile): Transform {
  const hash = createHash('sha256')
  let size = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length
      hash.update(chunk)
      callback(size > file.size ? new BotMovePackageError('bot-move-package-changed') : null, chunk)
    },
    flush(callback) {
      callback(
        size !== file.size || hash.digest('hex') !== file.sha256
          ? new BotMovePackageError('bot-move-package-changed')
          : null
      )
    }
  })
}

async function* plainStream(
  manifest: BotMovePackageManifest,
  entries: readonly BotMovePackageEntry[]
): AsyncGenerator<Buffer> {
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8')
  if (manifestBytes.length > BOT_MOVE_PACKAGE_MAX_MANIFEST_BYTES) {
    throw new BotMovePackageError('bot-move-package-size-limit')
  }
  const length = Buffer.alloc(4)
  length.writeUInt32BE(manifestBytes.length)
  yield Buffer.concat([HEADER, length, manifestBytes])
  for (const [index, entry] of entries.entries()) {
    const file = manifest.files[index]
    if (entry.bytes) {
      yield Buffer.from(entry.bytes)
      continue
    }
    // pipeline carries a read error (a file gone since it was hashed) into the pack's own failure.
    const chunks = new PassThrough()
    pipeline(createReadStream(entry.sourcePath), checkedTo(file), chunks).catch((error: unknown) =>
      chunks.destroy(error instanceof Error ? error : new Error(String(error)))
    )
    yield* chunks
  }
}

export type WrittenBotMovePackage = {
  manifest: BotMovePackageManifest
  /** The sealed file's SHA-256, checked whole before anything is read from it. */
  sha256: string
  bytes: number
  key: string
}

/** Packs `entries` into `outputPath`, sealed under a fresh key. A file that changes while it is read
 *  fails the pack rather than shipping something the manifest doesn't describe. */
export async function writeBotMovePackage(input: {
  outputPath: string
  moveId: string
  botName: string
  rowSchemas: Record<string, number>
  entries: readonly BotMovePackageEntry[]
}): Promise<WrittenBotMovePackage> {
  // Limits first: the copies below would otherwise allocate past them before the manifest refuses.
  const inMemoryBytes = input.entries.reduce((sum, entry) => sum + (entry.bytes?.length ?? 0), 0)
  if (
    input.entries.length > BOT_MOVE_PACKAGE_MAX_FILES ||
    inMemoryBytes > BOT_MOVE_PACKAGE_MAX_BYTES
  ) {
    throw new BotMovePackageError('bot-move-package-size-limit')
  }
  // One owned copy of each in-memory entry, so the bytes hashed are the bytes sealed.
  const entries = input.entries.map((entry) =>
    entry.bytes ? { path: entry.path, bytes: Uint8Array.from(entry.bytes) } : entry
  )
  const files: BotMovePackageFile[] = []
  for (const entry of entries) {
    files.push(await describe(entry))
  }
  const manifest = parseBotMovePackageManifest({
    schemaVersion: 1,
    kind: 'bot-move',
    moveId: input.moveId,
    botName: input.botName,
    createdAt: new Date().toISOString(),
    rowSchemas: input.rowSchemas,
    files
  })
  const key = newBotMovePackageKey()
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', botMovePackageKeyBytes(key), iv)
  const hash = createHash('sha256')
  const temporary = `${input.outputPath}.${randomBytes(6).toString('hex')}.tmp`
  const created = await mkdir(dirname(input.outputPath), { recursive: true, mode: 0o700 })
  const head = Buffer.concat([MAGIC, iv])
  hash.update(head)
  const hashed = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      callback(null, chunk)
    }
  })
  try {
    await writeFile(temporary, head, { mode: 0o600, flag: 'wx' })
    // The file stream is the pipeline's last stage, so a full disk fails the pack like any other step.
    await pipeline(
      Readable.from(plainStream(manifest, entries)),
      createGzip(),
      cipher,
      hashed,
      createWriteStream(temporary, { flags: 'a' })
    )
    const tag = cipher.getAuthTag()
    hash.update(tag)
    await appendFile(temporary, tag)
    const { size: bytes } = await stat(temporary)
    if (bytes > BOT_MOVE_PACKAGE_MAX_BYTES) {
      throw new BotMovePackageError('bot-move-package-size-limit')
    }
    await rename(temporary, input.outputPath)
    return { manifest, sha256: hash.digest('hex'), bytes, key }
  } catch (error) {
    await rm(temporary, { force: true })
    // A refused pack leaves none of the folders it made; one something else wrote into stays.
    for (let folder = dirname(input.outputPath); created; folder = dirname(folder)) {
      if (
        !(await rmdir(folder).then(
          () => true,
          () => false
        )) ||
        folder === created
      ) {
        break
      }
    }
    throw error
  }
}
