import { randomBytes } from 'node:crypto'
import { readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  parseProjectOrderDocument,
  type ParsedProjectOrderDocument
} from '../../shared/project-order-file/project-order-file-document'

export const PROJECT_ORDER_FILE_NAME = 'project-order.json'
export const PROJECT_ORDER_FILE_MAX_BYTES = 1024 * 1024

export type ReadProjectOrderFileResult =
  | { status: 'missing' }
  | {
      status: 'ok'
      projects: string[]
      document: ParsedProjectOrderDocument
      rawContent: string
    }
  | { status: 'invalid'; error: string }

export type WriteProjectOrderFileResult =
  | { written: true }
  | { written: false; readOnly: boolean; error: string }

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
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function readProjectOrderFile(filePath: string): Promise<ReadProjectOrderFileResult> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return { status: 'invalid', error: 'Project order path is not a regular file' }
    }
    if (info.size > PROJECT_ORDER_FILE_MAX_BYTES) {
      return {
        status: 'invalid',
        error: `Project order file exceeds ${PROJECT_ORDER_FILE_MAX_BYTES} bytes`
      }
    }
    const rawContent = await readFile(filePath, 'utf8')
    const parsed = parseProjectOrderDocument(rawContent)
    if (!parsed.ok) {
      return { status: 'invalid', error: parsed.error }
    }
    return {
      status: 'ok',
      projects: parsed.document.projects,
      document: parsed.document,
      rawContent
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

export async function resolveRealTargetPath(filePath: string): Promise<string> {
  try {
    return await realpath(filePath)
  } catch {
    return filePath
  }
}

async function renameWithWindowsRetry(tempPath: string, targetPath: string): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt < RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      await rename(tempPath, targetPath)
      return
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

export async function writeProjectOrderFileAtomic(
  filePath: string,
  content: string
): Promise<WriteProjectOrderFileResult> {
  // Follow symlinks (dotfiles / synced folders) so atomic rename updates the real target.
  const targetPath = await resolveRealTargetPath(filePath)
  const targetDir = dirname(targetPath)
  const suffix = randomBytes(6).toString('hex')
  const tempPath = join(targetDir, `.${basename(targetPath)}.${process.pid}.${suffix}.tmp`)

  try {
    await writeFile(tempPath, content, 'utf8')
    await renameWithWindowsRetry(tempPath, targetPath)
    return { written: true }
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    const code = getErrorCode(error)
    if (code === 'EXDEV') {
      try {
        await writeFile(targetPath, content, 'utf8')
        return { written: true }
      } catch (fallbackError) {
        const fallbackCode = getErrorCode(fallbackError)
        return {
          written: false,
          readOnly: Boolean(fallbackCode && READ_ONLY_CODES.has(fallbackCode)),
          error: fallbackError instanceof Error ? fallbackError.message : 'Write failed'
        }
      }
    }
    return {
      written: false,
      readOnly: Boolean(code && READ_ONLY_CODES.has(code)),
      error: error instanceof Error ? error.message : 'Write failed'
    }
  }
}
