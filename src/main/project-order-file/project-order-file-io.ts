import { randomBytes } from 'node:crypto'
import { constants as fsConstants, type Stats } from 'node:fs'
import {
  access,
  chmod,
  lstat,
  open,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  parseProjectOrderDocument,
  type ParsedProjectOrderDocument
} from '#shared/project-order-file/project-order-file-document'

export const PROJECT_ORDER_FILE_NAME = 'project-order.json'
export const PROJECT_ORDER_FILE_MAX_BYTES = 1024 * 1024

export type ProjectOrderFileSnapshot = {
  resolvedPath: string
  mtimeMs: number
  size: number
  ino: number
  mode: number
}

export type ReadProjectOrderFileResult =
  | { status: 'missing' }
  | {
      status: 'ok'
      projects: string[]
      document: ParsedProjectOrderDocument
      rawContent: string
      snapshot: ProjectOrderFileSnapshot
    }
  | { status: 'invalid'; error: string }

export type WriteProjectOrderFileResult =
  | { written: true }
  | {
      written: false
      reason:
        | 'read-only'
        | 'missing'
        | 'conflict'
        | 'target-changed'
        | 'write-held'
        | 'size-limit'
        | 'io-error'
      error: string
    }

export type WriteProjectOrderFileOptions = {
  isWriteHeld?: () => boolean
}

const WINDOWS_TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY'])
const READ_ONLY_CODES = new Set(['EACCES', 'EROFS', 'EPERM'])
const RENAME_MAX_ATTEMPTS = 3

export function getProjectOrderFilePath(homePath: string): string {
  return join(homePath, '.orca', PROJECT_ORDER_FILE_NAME)
}

type WriteFailureReason = Extract<WriteProjectOrderFileResult, { written: false }>['reason']

function failWrite(reason: WriteFailureReason, error: string): WriteProjectOrderFileResult {
  return { written: false, reason, error }
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

const MAX_SYMLINK_HOPS = 16

/** The path and each symlink target after it, dangling ones included, with cycle protection. */
export async function resolveSymlinkChain(filePath: string): Promise<string[]> {
  const chain = [filePath]
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop += 1) {
    const current = chain.at(-1)!
    try {
      if (!(await lstat(current)).isSymbolicLink()) {
        break
      }
      const next = resolve(dirname(current), await readlink(current))
      if (chain.includes(next)) {
        break
      }
      chain.push(next)
    } catch {
      break
    }
  }
  return chain
}

export async function resolveRealTargetPath(filePath: string): Promise<string> {
  try {
    return await realpath(filePath)
  } catch {
    // A dangling chain still has a final missing target worth watching.
    return (await resolveSymlinkChain(filePath)).at(-1)!
  }
}

async function readBoundedUtf8File(
  resolvedPath: string,
  maxBytes: number
): Promise<{ ok: true; rawContent: string; info: Stats } | { ok: false; error: string }> {
  // Reject non-regular files (e.g. POSIX FIFOs) before open() so reading cannot block.
  if (!(await stat(resolvedPath)).isFile()) {
    return { ok: false, error: 'Project order path is not a regular file' }
  }
  const fh = await open(resolvedPath, 'r')
  try {
    const info = await fh.stat()
    if (!info.isFile()) {
      return { ok: false, error: 'Project order path is not a regular file' }
    }
    if (info.size > maxBytes) {
      return { ok: false, error: `Project order file exceeds ${maxBytes} bytes` }
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await fh.read(buf, offset, buf.length - offset, offset)
      if (bytesRead === 0) {
        break
      }
      offset += bytesRead
    }
    if (offset > maxBytes) {
      return { ok: false, error: `Project order file exceeds ${maxBytes} bytes` }
    }
    return { ok: true, rawContent: buf.subarray(0, offset).toString('utf8'), info }
  } finally {
    await fh.close()
  }
}

export async function readProjectOrderFile(filePath: string): Promise<ReadProjectOrderFileResult> {
  try {
    const resolvedPath = await realpath(filePath)
    const bounded = await readBoundedUtf8File(resolvedPath, PROJECT_ORDER_FILE_MAX_BYTES)
    if (!bounded.ok) {
      return { status: 'invalid', error: bounded.error }
    }
    const { rawContent, info } = bounded
    const parsed = parseProjectOrderDocument(rawContent)
    if (!parsed.ok) {
      return { status: 'invalid', error: parsed.error }
    }
    return {
      status: 'ok',
      projects: parsed.document.projects,
      document: parsed.document,
      rawContent,
      snapshot: {
        resolvedPath,
        mtimeMs: info.mtimeMs,
        size: info.size,
        ino: info.ino,
        mode: info.mode & 0o777
      }
    }
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { status: 'missing' }
    }
    return {
      status: 'invalid',
      error: error instanceof Error ? error.message : 'Failed to read project order file'
    }
  }
}

async function renameWithWindowsRetry(
  tempPath: string,
  targetPath: string,
  verifyBeforeRename: () => Promise<WriteProjectOrderFileResult | null>
): Promise<WriteProjectOrderFileResult | null> {
  let lastError: unknown
  for (let attempt = 0; attempt < RENAME_MAX_ATTEMPTS; attempt += 1) {
    const failure = await verifyBeforeRename()
    if (failure) {
      return failure
    }
    try {
      await rename(tempPath, targetPath)
      return null
    } catch (error) {
      lastError = error
      const code = getErrorCode(error)
      if (
        process.platform !== 'win32' ||
        !code ||
        !WINDOWS_TRANSIENT_RENAME_CODES.has(code) ||
        attempt === RENAME_MAX_ATTEMPTS - 1
      ) {
        throw error
      }
      await delay(30 * (attempt + 1))
    }
  }
  throw lastError
}

async function verifyWritePreconditions(
  filePath: string,
  expected: ProjectOrderFileSnapshot,
  isWriteHeld?: () => boolean
): Promise<WriteProjectOrderFileResult | null> {
  if (isWriteHeld?.()) {
    return { written: false, reason: 'write-held', error: 'wsl-move-write-held' }
  }
  let currentResolvedPath: string
  let currentInfo: Awaited<ReturnType<typeof stat>>
  try {
    currentResolvedPath = await realpath(filePath)
    currentInfo = await stat(currentResolvedPath)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { written: false, reason: 'missing', error: 'Project order file was removed' }
    }
    return {
      written: false,
      reason: 'io-error',
      error: error instanceof Error ? error.message : 'Failed to verify project order file'
    }
  }
  if (currentResolvedPath !== expected.resolvedPath) {
    return failWrite('target-changed', 'Project order symlink target changed before commit')
  }
  if (
    currentInfo.ino !== expected.ino ||
    currentInfo.mtimeMs !== expected.mtimeMs ||
    currentInfo.size !== expected.size
  ) {
    return failWrite('conflict', 'Project order file changed externally before commit')
  }
  // Check target write permission explicitly so POSIX rename cannot silently replace a read-only file.
  try {
    await access(currentResolvedPath, fsConstants.W_OK)
  } catch (error) {
    return {
      written: false,
      reason: 'read-only',
      error: error instanceof Error ? error.message : 'Project order file is read-only'
    }
  }
  // Re-check write-hold synchronously after all awaits so a hold activated mid-check still blocks the next syscall.
  if (isWriteHeld?.()) {
    return { written: false, reason: 'write-held', error: 'wsl-move-write-held' }
  }
  return null
}

export async function writeProjectOrderFileAtomic(
  filePath: string,
  content: string,
  expected: ProjectOrderFileSnapshot,
  options?: WriteProjectOrderFileOptions
): Promise<WriteProjectOrderFileResult> {
  const isWriteHeld = options?.isWriteHeld
  if (Buffer.byteLength(content, 'utf8') > PROJECT_ORDER_FILE_MAX_BYTES) {
    return failWrite(
      'size-limit',
      `Project order file would exceed ${PROJECT_ORDER_FILE_MAX_BYTES} bytes`
    )
  }

  const preconditionFailure = await verifyWritePreconditions(filePath, expected, isWriteHeld)
  if (preconditionFailure) {
    return preconditionFailure
  }

  const targetPath = expected.resolvedPath
  const targetDir = dirname(targetPath)
  const targetMode = expected.mode || 0o644
  const suffix = randomBytes(6).toString('hex')
  const tempPath = join(targetDir, `.${basename(targetPath)}.${process.pid}.${suffix}.tmp`)

  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: targetMode })
    if (process.platform !== 'win32') {
      // Bypass process umask so original group/other mode bits (e.g. 0664) stay intact across replacement.
      await chmod(tempPath, targetMode)
    }
    const renameFailure = await renameWithWindowsRetry(tempPath, targetPath, () =>
      verifyWritePreconditions(filePath, expected, isWriteHeld)
    )
    if (renameFailure) {
      await unlink(tempPath).catch(() => undefined)
      return renameFailure
    }
    return { written: true }
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    const code = getErrorCode(error)
    if (code === 'EXDEV') {
      // Refuse non-atomic in-place truncation across mount boundaries (e.g. single-file bind mounts) to keep existing content intact.
      return {
        written: false,
        reason: 'io-error',
        error: 'Cannot atomically replace project order file across mount points'
      }
    }
    return {
      written: false,
      reason: code && READ_ONLY_CODES.has(code) ? 'read-only' : 'io-error',
      error: error instanceof Error ? error.message : 'Write failed'
    }
  }
}
