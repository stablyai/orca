import { runProcess } from '@orca/process-host'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createZstdCompress, createZstdDecompress } from 'node:zlib'
import { TransferTooLargeError } from './worker-transfer-staging'
import { WORKER_TRANSFER_MAX_BYTES_LIMIT } from '#shared/orchestration/transfer/worker-transfer-contract'

const TAR_TIMEOUT_MS = 10 * 60_000

/** Runs tar; a non-zero exit or a timeout throws with its stderr. */
async function tar(args: string[], maxOutputBytes = 16 * 1024 * 1024): Promise<string> {
  const result = await runProcess({
    program: 'tar',
    args,
    timeoutMs: TAR_TIMEOUT_MS,
    maxOutputBytes
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `tar ${args[0]} failed: ${String(result.stderr).trim() || `exit ${result.code}`}`
    )
  }
  return String(result.stdout)
}
// Names the archive may not carry: they would not survive tar's file list or a Windows checkout.
const UNSAFE_NAME = /[\n\r\0\\]/
const MAX_FILES = 100_000
/** The unpacked tar either side accepts, so a small archive cannot fill the receiving disk. */
const MAX_UNPACKED_BYTES = WORKER_TRANSFER_MAX_BYTES_LIMIT

export class TransferPathError extends Error {}

/** `child` is `root` itself or inside it, on resolved real paths. */
function inside(root: string, child: string): boolean {
  const rel = relative(root, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * The regular files the paths name inside the worktree, as worktree-relative `/` paths. A path
 * that resolves outside the worktree (through `..`, an absolute path or a symlink) refuses the
 * whole send; symlinks inside a named directory are skipped, never followed.
 */
export async function collectSendFiles(
  worktree: string,
  paths: readonly string[]
): Promise<{ files: string[]; skipped: string[] }> {
  const root = await realpath(worktree)
  const files = new Set<string>()
  const skipped: string[] = []
  for (const given of paths) {
    const absolute = resolve(root, given)
    if (!inside(root, absolute)) {
      throw new TransferPathError(`${given} is outside the worker's worktree.`)
    }
    const real = await realpath(absolute).catch(() => null)
    if (real === null) {
      throw new TransferPathError(`${given} does not exist in the worker's worktree.`)
    }
    if (!inside(root, real)) {
      throw new TransferPathError(`${given} resolves outside the worker's worktree.`)
    }
    await walk(root, real, files, skipped)
  }
  return { files: [...files].sort(), skipped }
}

async function walk(root: string, path: string, files: Set<string>, skipped: string[]) {
  const info = await lstat(path)
  const rel = relative(root, path).split(sep).join('/')
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
    skipped.push(rel)
    return
  }
  if (info.isFile()) {
    if (rel === '' || UNSAFE_NAME.test(rel)) {
      skipped.push(rel)
      return
    }
    files.add(rel)
    if (files.size > MAX_FILES) {
      throw new TransferPathError(`More than ${MAX_FILES} files; send fewer paths.`)
    }
    return
  }
  if (rel === '.git' || rel.endsWith('/.git')) {
    skipped.push(rel)
    return
  }
  for (const name of await readdir(path)) {
    await walk(root, join(path, name), files, skipped)
  }
}

/** `<dir>/files.tar.zst` holding exactly `files` (relative to `root`), and nothing else. */
export async function packFiles(
  root: string,
  files: readonly string[],
  dir: string
): Promise<string> {
  const list = join(dir, 'files.list')
  const plain = join(dir, 'files.tar')
  const out = join(dir, 'files.tar.zst')
  // NUL-separated with --null: GNU tar reads a leading-hyphen name in a plain list as an option.
  await writeFile(list, `${files.join('\0')}\0`, { mode: 0o600 })
  await tar(['-cf', plain, '-C', root, '--null', '-T', list])
  const unpacked = (await stat(plain)).size
  if (unpacked > MAX_UNPACKED_BYTES) {
    await rm(plain, { force: true })
    throw new TransferTooLargeError(unpacked, MAX_UNPACKED_BYTES)
  }
  await pipeline(
    createReadStream(plain),
    createZstdCompress(),
    createWriteStream(out, { mode: 0o600 })
  )
  await rm(plain, { force: true })
  return out
}

/** A relative path with no empty, `.` or `..` part, that no other declared file is under. */
export function checkDeclaredFiles(files: readonly string[]): void {
  const all = new Set(files)
  for (const file of files) {
    const parts = file.split('/')
    if (
      UNSAFE_NAME.test(file) ||
      isAbsolute(file) ||
      /^[A-Za-z]:/.test(file) ||
      parts.some((part) => part === '' || part === '.' || part === '..')
    ) {
      throw new TransferPathError(`The transfer names an unsafe path: ${JSON.stringify(file)}.`)
    }
    for (let i = 1; i < parts.length; i += 1) {
      if (all.has(parts.slice(0, i).join('/'))) {
        throw new TransferPathError(`The transfer names ${file} under another file.`)
      }
    }
  }
}

/**
 * Unpacks a received archive into `dest` (made fresh): only when it lists exactly the declared
 * files, every one a safe relative path, so nothing lands outside `dest`.
 */
export async function unpackFiles(
  archive: string,
  dir: string,
  dest: string,
  declared: readonly string[]
): Promise<void> {
  checkDeclaredFiles(declared)
  const plain = join(dir, 'received.tar')
  await pipeline(
    createReadStream(archive),
    createZstdDecompress(),
    capBytes(MAX_UNPACKED_BYTES),
    createWriteStream(plain)
  ).catch(async (error: unknown) => {
    await rm(plain, { force: true })
    throw error
  })
  const listed = (await tar(['-tf', plain], 64 * 1024 * 1024))
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '')
  const want = [...declared].sort()
  const got = [...listed].sort()
  if (want.length !== got.length || want.some((name, i) => name !== got[i])) {
    throw new TransferPathError('The archive does not hold exactly the declared files.')
  }
  await mkdir(dest, { recursive: true, mode: 0o700 })
  await tar(['-xf', plain, '-C', dest])
  await rm(plain, { force: true })
}

/** Passes bytes through until more than `max` went by, then fails the pipeline. */
function capBytes(max: number): Transform {
  let seen = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length
      done(
        seen > max ? new TransferPathError(`The archive unpacks to over ${max} bytes.`) : null,
        chunk
      )
    }
  })
}
