import { randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import {
  access,
  chmod,
  lstat,
  readFile,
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
} from '../../shared/project-order-file/project-order-file-document'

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

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

export async function resolveRealTargetPath(filePath: string): Promise<string> {
  try {
    return await realpath(filePath)
  } catch {
    // If filePath is a dangling symlink, still resolve its intended target path for watchers.
    try {
      const linkInfo = await lstat(filePath)
      if (linkInfo.isSymbolicLink()) {
        const rawLink = await readlink(filePath)
        return resolve(dirname(filePath), rawLink)
      }
    } catch {
      // Missing path; return original path.
    }
    return filePath
  }
}

export async function readProjectOrderFile(filePath: string): Promise<ReadProjectOrderFileResult> {
  try {
    const resolvedPath = await realpath(filePath)
    const info = await stat(resolvedPath)
    if (!info.isFile()) {
      return { status: 'invalid', error: 'Project order path is not a regular file' }
    }
    if (info.size > PROJECT_ORDER_FILE_MAX_BYTES) {
      return {
        status: 'invalid',
        error: `Project order file exceeds ${PROJECT_ORDER_FILE_MAX_BYTES} bytes`
      }
    }
    const rawContent = await readFile(resolvedPath, 'utf8')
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
    return {
      written: false,
      reason: 'target-changed',
      error: 'Project order symlink target changed before commit'
    }
  }
  if (
    currentInfo.ino !== expected.ino ||
    currentInfo.mtimeMs !== expected.mtimeMs ||
    currentInfo.size !== expected.size
  ) {
    return {
      written: false,
      reason: 'conflict',
      error: 'Project order file changed externally before commit'
    }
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
    return {
      written: false,
      reason: 'size-limit',
      error: `Project order file would exceed ${PROJECT_ORDER_FILE_MAX_BYTES} bytes`
    }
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
      const fallbackFailure = await verifyWritePreconditions(filePath, expected, isWriteHeld)
      if (fallbackFailure) {
        return fallbackFailure
      }
      try {
        await writeFile(targetPath, content, 'utf8')
        return { written: true }
      } catch (fallbackError) {
        const fallbackCode = getErrorCode(fallbackError)
        return {
          written: false,
          reason: fallbackCode && READ_ONLY_CODES.has(fallbackCode) ? 'read-only' : 'io-error',
          error: fallbackError instanceof Error ? fallbackError.message : 'Write failed'
        }
      }
    }
    return {
      written: false,
      reason: code && READ_ONLY_CODES.has(code) ? 'read-only' : 'io-error',
      error: error instanceof Error ? error.message : 'Write failed'
    }
  }
}
