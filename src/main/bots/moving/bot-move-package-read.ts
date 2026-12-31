// Opening a moved bot's package on the new computer: the whole sealed file checked against the
// SHA-256 from the move record, then opened with its key and unpacked file by file, each checked
// against the manifest. Streamed, so a package never sits in memory.
import { isFileMissing } from '#shared/errors/errno-code'
import { createDecipheriv, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import {
  BOT_MOVE_PACKAGE_HEADER,
  BOT_MOVE_PACKAGE_IV_BYTES,
  BOT_MOVE_PACKAGE_MAGIC,
  BOT_MOVE_PACKAGE_MAX_BYTES,
  BOT_MOVE_PACKAGE_MAX_MANIFEST_BYTES as MAX_MANIFEST_BYTES,
  BOT_MOVE_PACKAGE_TAG_BYTES,
  BotMovePackageError,
  botMovePackageKeyBytes,
  parseBotMovePackageManifest,
  sha256OfFile,
  type BotMovePackageManifest
} from './bot-move-package'

const MAGIC = BOT_MOVE_PACKAGE_MAGIC
const HEADER = BOT_MOVE_PACKAGE_HEADER
const IV_BYTES = BOT_MOVE_PACKAGE_IV_BYTES
const TAG_BYTES = BOT_MOVE_PACKAGE_TAG_BYTES

/** Reads exactly as many bytes as asked from a chunk stream, and says whether anything is left. */
class ByteReader {
  private buffered: Buffer = Buffer.alloc(0)
  private done = false

  constructor(private readonly source: AsyncIterator<Buffer>) {}

  private async next(): Promise<Buffer | null> {
    if (this.done) {
      return null
    }
    const next = await this.source.next()
    if (next.done) {
      this.done = true
      return null
    }
    return next.value
  }

  private async fill(): Promise<boolean> {
    const next = await this.next()
    if (next) {
      this.buffered = Buffer.concat([this.buffered, next])
    }
    return next !== null
  }

  async readExact(count: number): Promise<Buffer> {
    // Gathered and joined once: a large manifest is never copied again per chunk.
    if (this.buffered.length < count) {
      const parts = [this.buffered]
      let have = this.buffered.length
      while (have < count) {
        const next = await this.next()
        if (!next) {
          throw new BotMovePackageError('bot-move-package-unreadable')
        }
        parts.push(next)
        have += next.length
      }
      this.buffered = Buffer.concat(parts, have)
    }
    const out = this.buffered.subarray(0, count)
    this.buffered = this.buffered.subarray(count)
    return out
  }

  /** Writes the next `count` bytes to `path`, hashing them as they go. */
  async copyTo(count: number, path: string): Promise<string> {
    const hash = createHash('sha256')
    const out = await open(path, 'wx', 0o600)
    try {
      let left = count
      while (left > 0) {
        if (this.buffered.length === 0 && !(await this.fill())) {
          throw new BotMovePackageError('bot-move-package-unreadable')
        }
        const piece = this.buffered.subarray(0, Math.min(left, this.buffered.length))
        this.buffered = this.buffered.subarray(piece.length)
        hash.update(piece)
        // A short write would leave the file cut while its hash matched: write what is left.
        for (let written = 0; written < piece.length;) {
          const { bytesWritten } = await out.write(piece, written, piece.length - written)
          if (bytesWritten <= 0) {
            throw new BotMovePackageError('bot-move-package-unreadable')
          }
          written += bytesWritten
        }
        left -= piece.length
      }
    } finally {
      await out.close()
    }
    return hash.digest('hex')
  }

  async atEnd(): Promise<boolean> {
    return this.buffered.length === 0 && !(await this.fill()) && this.buffered.length === 0
  }
}

function insideFolder(folder: string, path: string): string {
  const target = resolve(folder, ...path.split('/'))
  const back = relative(folder, target)
  if (back === '' || isAbsolute(back) || back.split(sep).includes('..')) {
    throw new BotMovePackageError('bot-move-package-path')
  }
  return target
}

/** Checks the sealed file against the SHA-256 from the move record, opens it with the key, and
 *  unpacks every file into a new `destinationDirectory`, each checked against the manifest. Anything
 *  wrong removes the folder and throws; nothing outside it is written. */
export async function readBotMovePackage(input: {
  packagePath: string
  sha256: string
  key: string
  destinationDirectory: string
  /** The row schema versions this build runs; a package from another one is refused. */
  rowSchemas: Record<string, number>
}): Promise<BotMovePackageManifest> {
  const key = botMovePackageKeyBytes(input.key)
  const { size } = await stat(input.packagePath).catch((error: unknown) => {
    throw isFileMissing(error) ? new BotMovePackageError('bot-move-package-missing') : error
  })
  if (size > BOT_MOVE_PACKAGE_MAX_BYTES) {
    throw new BotMovePackageError('bot-move-package-size-limit')
  }
  if ((await sha256OfFile(input.packagePath)) !== input.sha256) {
    throw new BotMovePackageError('bot-move-package-digest-mismatch')
  }
  if (size < MAGIC.length + IV_BYTES + TAG_BYTES) {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  const head = Buffer.alloc(MAGIC.length + IV_BYTES)
  const tag = Buffer.alloc(TAG_BYTES)
  const handle = await open(input.packagePath, 'r')
  try {
    await handle.read(head, 0, head.length, 0)
    await handle.read(tag, 0, TAG_BYTES, size - TAG_BYTES)
  } finally {
    await handle.close()
  }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length))
  decipher.setAuthTag(tag)
  const plain = new PassThrough()
  // Every stage's failure (a wrong key, a forged tag, bad gzip) ends up as one unreadable package.
  const failed = (error: unknown): never => {
    if (error instanceof BotMovePackageError) {
      throw error
    }
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  await mkdir(dirname(input.destinationDirectory), { recursive: true })
  await mkdir(input.destinationDirectory, { mode: 0o700 }).catch((error: unknown) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed mkdir throws an errno error; any other value has no code.
    throw (error as NodeJS.ErrnoException).code === 'EEXIST'
      ? new BotMovePackageError('bot-move-package-destination-exists')
      : error
  })
  try {
    // Started once its folder exists, so a refused folder leaves no stream open. pipeline tears every
    // stage down together, whichever fails or is abandoned first.
    pipeline(
      createReadStream(input.packagePath, { start: head.length, end: size - TAG_BYTES - 1 }),
      decipher,
      createGunzip(),
      plain
    ).catch((error: unknown) =>
      plain.destroy(error instanceof Error ? error : new Error(String(error)))
    )
    const reader = new ByteReader(plain[Symbol.asyncIterator]())
    const manifest = await (async () => {
      if (!(await reader.readExact(HEADER.length)).equals(HEADER)) {
        throw new BotMovePackageError('bot-move-package-unreadable')
      }
      const length = (await reader.readExact(4)).readUInt32BE()
      if (length > MAX_MANIFEST_BYTES) {
        throw new BotMovePackageError('bot-move-package-unreadable')
      }
      let value: unknown
      try {
        value = JSON.parse((await reader.readExact(length)).toString('utf8'))
      } catch {
        throw new BotMovePackageError('bot-move-package-unreadable')
      }
      return parseBotMovePackageManifest(value)
    })().catch(failed)
    for (const [store, version] of Object.entries(manifest.rowSchemas)) {
      if (input.rowSchemas[store] !== version) {
        throw new BotMovePackageError('bot-move-package-schema-mismatch')
      }
    }
    for (const file of manifest.files) {
      const target = insideFolder(input.destinationDirectory, file.path)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      const digest = await reader.copyTo(file.size, target).catch(failed)
      if (digest !== file.sha256) {
        throw new BotMovePackageError('bot-move-package-file-mismatch')
      }
    }
    // Reading to the end also runs the cipher's final step, which checks the tag.
    if (!(await reader.atEnd().catch(failed))) {
      throw new BotMovePackageError('bot-move-package-file-mismatch')
    }
    return manifest
  } catch (error) {
    plain.destroy()
    await rm(input.destinationDirectory, { recursive: true, force: true })
    throw error
  }
}
