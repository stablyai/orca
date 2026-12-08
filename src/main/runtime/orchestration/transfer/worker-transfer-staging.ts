import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WORKER_TRANSFER_CHUNK_BYTES } from '../../../../shared/orchestration/transfer/worker-transfer-contract'

/** One pack on this host: made here (outgoing) or being received (incoming). */
type Staged = {
  dir: string
  file: string
  bytes: number
  sha256: string
  expiresAt: number
  /** Chunk writes of one transfer run one at a time. */
  queue: Promise<unknown>
}

// A transfer with no step for this long is dropped; each step extends it.
const IDLE_MS = 30 * 60 * 1000
const MAX_OPEN = 16

const staged = new Map<string, Staged>()
// Staging left by a restart in the middle of a transfer is removed on this process's first one.
let swept = false

export function transferRoot(userDataPath: string): string {
  return join(userDataPath, 'worker-transfers')
}

function stagingDir(userDataPath: string, transferId: string): string {
  return join(transferRoot(userDataPath), 'staging', transferId)
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  return hash.digest('hex')
}

/** A fresh private directory for a pack made here; refused when this host holds too many. */
export async function openOutgoing(userDataPath: string, transferId: string): Promise<string> {
  if (!swept) {
    swept = true
    await sweepStaging(userDataPath)
  }
  expireStaged()
  if (staged.size >= MAX_OPEN || staged.has(transferId)) {
    throw new Error('This host is already moving as many transfers as it allows; try again soon.')
  }
  const dir = stagingDir(userDataPath, transferId)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return dir
}

export class TransferTooLargeError extends Error {
  constructor(bytes: number, maxBytes: number) {
    super(`The pack comes to ${bytes} bytes, over the ${maxBytes}-byte cap (--max-bytes).`)
  }
}

/** Registers a finished pack so its chunks can be read; one over the cap is removed instead. */
export async function publishOutgoing(
  transferId: string,
  dir: string,
  file: string,
  maxBytes: number
): Promise<{ bytes: number; sha256: string }> {
  const bytes = (await stat(file)).size
  if (bytes > maxBytes) {
    await rm(dir, { recursive: true, force: true })
    throw new TransferTooLargeError(bytes, maxBytes)
  }
  const sha256 = await sha256File(file)
  staged.set(transferId, {
    dir,
    file,
    bytes,
    sha256,
    expiresAt: Date.now() + IDLE_MS,
    queue: Promise.resolve()
  })
  return { bytes, sha256 }
}

export async function readStagedChunk(
  transferId: string,
  offset: number
): Promise<{ contentBase64: string; eof: boolean }> {
  const entry = requireStaged(transferId)
  if (offset > entry.bytes) {
    throw new Error('The requested offset is past the end of the transfer.')
  }
  const length = Math.min(WORKER_TRANSFER_CHUNK_BYTES, entry.bytes - offset)
  if (length === 0) {
    return { contentBase64: '', eof: true }
  }
  const handle = await open(entry.file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    if (bytesRead === 0) {
      throw new Error('The transfer file ended before its recorded size.')
    }
    entry.expiresAt = Date.now() + IDLE_MS
    return {
      contentBase64: buffer.subarray(0, bytesRead).toString('base64'),
      eof: offset + bytesRead >= entry.bytes
    }
  } finally {
    await handle.close()
  }
}

/** Opens a receive declared whole: its size and checksum are fixed up front. */
export async function beginIncoming(
  userDataPath: string,
  transferId: string,
  declared: { bytes: number; sha256: string }
): Promise<void> {
  const dir = await openOutgoing(userDataPath, transferId)
  const file = join(dir, 'incoming.pack')
  await writeFile(file, '', { mode: 0o600 })
  staged.set(transferId, {
    dir,
    file,
    bytes: declared.bytes,
    sha256: declared.sha256,
    expiresAt: Date.now() + IDLE_MS,
    queue: Promise.resolve()
  })
}

/** Appends one chunk at the file's end; a repeated chunk is answered with the size held, never doubled. */
export function writeIncomingChunk(
  transferId: string,
  offset: number,
  contentBase64: string
): Promise<{ size: number }> {
  const entry = requireStaged(transferId)
  const run = async (): Promise<{ size: number }> => {
    const bytes = Buffer.from(contentBase64, 'base64')
    const size = (await stat(entry.file)).size
    if (size !== offset) {
      return { size }
    }
    if (bytes.length === 0 || offset + bytes.length > entry.bytes) {
      throw new Error('The chunk does not fit the declared transfer size.')
    }
    await writeFile(entry.file, bytes, { flag: 'a', mode: 0o600 })
    entry.expiresAt = Date.now() + IDLE_MS
    return { size: size + bytes.length }
  }
  const next = entry.queue.then(run, run)
  entry.queue = next.catch(() => undefined)
  return next
}

/** The received file once it is whole and matches its declared checksum. */
export async function verifiedIncoming(transferId: string): Promise<{ dir: string; file: string }> {
  const entry = requireStaged(transferId)
  await entry.queue
  const size = (await stat(entry.file)).size
  if (size !== entry.bytes) {
    throw new Error(`The transfer arrived incomplete (${size} of ${entry.bytes} bytes).`)
  }
  if ((await sha256File(entry.file)) !== entry.sha256) {
    throw new Error('The transfer does not match its checksum.')
  }
  return { dir: entry.dir, file: entry.file }
}

export async function discardStaged(transferId: string): Promise<void> {
  const entry = staged.get(transferId)
  staged.delete(transferId)
  if (entry) {
    await entry.queue.catch(() => undefined)
    await rm(entry.dir, { recursive: true, force: true })
  }
}

async function sweepStaging(userDataPath: string): Promise<void> {
  const root = join(transferRoot(userDataPath), 'staging')
  const names = await readdir(root).catch((): string[] => [])
  await Promise.all(
    names
      .filter((name) => !staged.has(name))
      .map((name) => rm(join(root, name), { recursive: true, force: true }))
  )
}

function requireStaged(transferId: string): Staged {
  expireStaged()
  const entry = staged.get(transferId)
  if (!entry) {
    throw new Error('Unknown or expired transfer.')
  }
  return entry
}

function expireStaged(): void {
  const now = Date.now()
  for (const [id, entry] of staged) {
    if (entry.expiresAt < now) {
      staged.delete(id)
      void rm(entry.dir, { recursive: true, force: true })
    }
  }
}
