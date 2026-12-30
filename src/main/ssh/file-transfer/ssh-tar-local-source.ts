/** Stream a validated local directory tree as a POSIX ustar/PAX tar (optionally gzipped) with O_NOFOLLOW + containment checks. */
import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { extname, isAbsolute, join as pathJoin, relative, sep } from 'node:path'
import { PassThrough, type Readable } from 'node:stream'
import { createGzip } from 'node:zlib'
import {
  encodeTarEntryHeaders,
  TAR_BLOCK_BYTES,
  TarExecUnavailableError,
  ZERO_EOF_BLOCKS
} from './ssh-tar-ustar-format'
export { TarExecUnavailableError }

const FILE_READ_CHUNK_BYTES = 64 * 1024

const ALREADY_COMPRESSED_EXTENSIONS = new Set([
  '.gz',
  '.tgz',
  '.xz',
  '.txz',
  '.bz2',
  '.tbz2',
  '.zst',
  '.zip'
])

export type StreamedLocalTar = {
  stdout: Readable
  done: Promise<void>
  localFailure: () => Error | null
  stop: () => void
}

/** Decide whether gzipping helps (skip double-compressing directories containing only compressed archives). */
export async function shouldCompressLocalTarTree(
  localDir: string,
  signal?: AbortSignal
): Promise<boolean> {
  const rootRealPath = await realpath(localDir)
  let compressible = false
  const walk = async (dir: string): Promise<void> => {
    signal?.throwIfAborted()
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      signal?.throwIfAborted()
      const fullPath = pathJoin(dir, entry.name)
      // Match sftp-upload.ts: reject escaping/dangling symlinks via realpath before skipping interior symlinks.
      await assertInsideRoot(rootRealPath, fullPath)
      const stat = await lstat(fullPath)
      if (stat.isSymbolicLink()) {
        continue
      }
      if (stat.isDirectory()) {
        await walk(fullPath)
        if (compressible) {
          return
        }
        continue
      }
      if (stat.isFile() && !ALREADY_COMPRESSED_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        compressible = true
        return
      }
    }
  }
  await walk(localDir)
  return compressible
}

/** Stream a directory tree as POSIX ustar/PAX tar while enforcing root containment and O_NOFOLLOW per entry. */
export function createLocalTarStream(
  localDir: string,
  compress: boolean,
  signal?: AbortSignal
): StreamedLocalTar {
  const cancel = new AbortController()
  const tarStream = new PassThrough({ highWaterMark: 256 * 1024 })
  const outStream: Readable = compress
    ? tarStream.pipe(createGzip({ level: 1, chunkSize: 64 * 1024 }))
    : tarStream
  let streamError: Error | null = null
  let producerFailure: Error | null = null
  let stoppedByCaller = false
  const recordError = (error: Error): void => {
    streamError ??= error
  }
  // Keep error listeners attached before execCommand pipes stdout so early errors cannot crash Electron main.
  tarStream.on('error', recordError)
  if (outStream !== tarStream) {
    outStream.on('error', recordError)
  }

  const onCallerAbort = (): void => {
    stoppedByCaller = true
    cancel.abort(signal?.reason)
    tarStream.destroy()
    outStream.destroy()
  }
  signal?.addEventListener('abort', onCallerAbort, { once: true })
  if (signal?.aborted) {
    onCallerAbort()
  }

  const done = (async (): Promise<void> => {
    try {
      await writeTarArchive(localDir, tarStream, cancel.signal)
      await endWritable(tarStream, cancel.signal)
      if (streamError) {
        throw streamError
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      if (!stoppedByCaller) {
        producerFailure ??= err
      }
      if (!tarStream.destroyed) {
        tarStream.destroy(err)
      }
      if (outStream !== tarStream && !outStream.destroyed) {
        outStream.destroy(err)
      }
      throw err
    } finally {
      signal?.removeEventListener('abort', onCallerAbort)
    }
  })()
  // Prevent unhandled rejection if caller fails on remote side before awaiting `done`.
  done.catch(() => {})

  return {
    stdout: outStream,
    done,
    localFailure: () => producerFailure,
    stop: () => {
      stoppedByCaller = true
      cancel.abort(new Error('Tar stream stopped'))
      if (!tarStream.destroyed) {
        tarStream.destroy()
      }
      if (outStream !== tarStream && !outStream.destroyed) {
        outStream.destroy()
      }
    }
  }
}

async function writeTarArchive(
  localDir: string,
  target: PassThrough,
  signal: AbortSignal
): Promise<void> {
  const rootRealPath = await realpath(localDir)
  const writeDir = async (dirPath: string, relPrefix: string): Promise<void> => {
    signal.throwIfAborted()
    await assertInsideRoot(rootRealPath, dirPath)
    const entries = await readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      signal.throwIfAborted()
      const fullPath = pathJoin(dirPath, entry.name)
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      // Match sftp-upload.ts: reject escaping/dangling symlinks via realpath before skipping interior symlinks.
      await assertInsideRoot(rootRealPath, fullPath)
      const stat = await lstat(fullPath)
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
        continue
      }
      if (stat.isDirectory()) {
        // Strip group/world bits so root SSH extractions stay private even when GNU tar ignores umask.
        for (const block of encodeTarEntryHeaders(`${relPath}/`, 0, 0o700, stat.mtimeMs, '5')) {
          await writeChunk(target, block, signal)
        }
        await writeDir(fullPath, relPath)
        continue
      }
      await writeValidatedFile(target, rootRealPath, fullPath, relPath, stat, signal)
    }
  }
  await writeDir(localDir, '')
  await writeChunk(target, ZERO_EOF_BLOCKS, signal)
}

async function writeValidatedFile(
  target: PassThrough,
  rootRealPath: string,
  fullPath: string,
  relPath: string,
  expectedStat: Awaited<ReturnType<typeof lstat>>,
  signal: AbortSignal
): Promise<void> {
  const handle = await open(fullPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    // Revalidate containment and inode identity after open() so a swapped parent symlink cannot escape root.
    await assertInsideRoot(rootRealPath, fullPath)
    const verified = await lstat(fullPath)
    if (
      !opened.isFile() ||
      verified.isSymbolicLink() ||
      !verified.isFile() ||
      opened.size !== expectedStat.size ||
      opened.size !== verified.size ||
      (expectedStat.ino !== 0 && opened.ino !== 0 && opened.ino !== expectedStat.ino) ||
      (verified.ino !== 0 && opened.ino !== 0 && opened.ino !== verified.ino) ||
      (expectedStat.dev !== 0 && opened.dev !== 0 && opened.dev !== expectedStat.dev) ||
      (verified.dev !== 0 && opened.dev !== 0 && opened.dev !== verified.dev)
    ) {
      throw new Error(`File changed during upload: ${fullPath}`)
    }
    // Keep private owner-writable permissions (stripping group/world bits for root SSH safety) even on read-only bundles.
    const fileMode = (opened.mode & 0o700) | 0o600
    for (const block of encodeTarEntryHeaders(
      relPath,
      opened.size,
      fileMode,
      opened.mtimeMs,
      '0'
    )) {
      await writeChunk(target, block, signal)
    }

    const buf = Buffer.allocUnsafe(Math.min(FILE_READ_CHUNK_BYTES, Math.max(1, opened.size)))
    let remaining = opened.size
    let offset = 0
    while (remaining > 0) {
      signal.throwIfAborted()
      const toRead = Math.min(buf.length, remaining)
      const { bytesRead } = await handle.read(buf, 0, toRead, offset)
      if (bytesRead <= 0) {
        throw new Error(`File changed during upload: ${fullPath}`)
      }
      await writeChunk(target, Buffer.from(buf.subarray(0, bytesRead)), signal)
      offset += bytesRead
      remaining -= bytesRead
    }
    const remainder = opened.size % TAR_BLOCK_BYTES
    if (remainder !== 0) {
      await writeChunk(target, Buffer.alloc(TAR_BLOCK_BYTES - remainder), signal)
    }
  } finally {
    await handle.close()
  }
}

async function assertInsideRoot(rootRealPath: string, candidatePath: string): Promise<void> {
  const candidateRealPath = await realpath(candidatePath)
  const rel = relative(rootRealPath, candidateRealPath)
  if (rel !== '' && (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))) {
    throw new Error(`Path escaped upload root: ${candidatePath}`)
  }
}

function writeChunk(target: PassThrough, chunk: Buffer, signal: AbortSignal): Promise<void> {
  if (signal.aborted || target.destroyed) {
    return Promise.reject(signal.reason ?? new Error('Tar stream closed'))
  }
  if (target.write(chunk)) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      target.off('drain', onDrain)
      target.off('close', onClose)
      target.off('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const onDrain = (): void => {
      cleanup()
      resolve()
    }
    const onClose = (): void => {
      cleanup()
      reject(new Error('Tar stream closed'))
    }
    const onError = (err: Error): void => {
      cleanup()
      reject(err)
    }
    const onAbort = (): void => {
      cleanup()
      reject(signal.reason ?? new Error('Tar stream aborted'))
    }
    target.once('drain', onDrain)
    target.once('close', onClose)
    target.once('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function endWritable(target: PassThrough, signal: AbortSignal): Promise<void> {
  if (signal.aborted || target.destroyed) {
    return Promise.reject(signal.reason ?? new Error('Tar stream closed'))
  }
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      target.off('finish', onFinish)
      target.off('error', onError)
      target.off('close', onClose)
      signal.removeEventListener('abort', onAbort)
    }
    const onFinish = (): void => {
      cleanup()
      resolve()
    }
    const onError = (err: Error): void => {
      cleanup()
      reject(err)
    }
    const onClose = (): void => {
      cleanup()
      reject(new Error('Tar stream closed'))
    }
    const onAbort = (): void => {
      cleanup()
      reject(signal.reason ?? new Error('Tar stream aborted'))
    }
    target.once('finish', onFinish)
    target.once('error', onError)
    target.once('close', onClose)
    signal.addEventListener('abort', onAbort, { once: true })
    target.end()
  })
}
