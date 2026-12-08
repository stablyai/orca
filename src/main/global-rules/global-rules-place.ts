import { randomUUID } from 'node:crypto'
import { chmod, link, lstat, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode } from './global-rules-fs'

export const HARDLINK_FALLBACK_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EXDEV'])

export async function writePrivateTempFile(
  dir: string,
  prefix: string,
  content: Buffer | string,
  mode?: number
): Promise<string> {
  const tempPath = join(dir, `.${prefix}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, content, { flag: 'wx', mode: 0o600 })
    if (mode !== undefined && process.platform !== 'win32') {
      await chmod(tempPath, mode)
    }
    return tempPath
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function moveIntoEmptyPath(sourcePath: string, targetPath: string): Promise<boolean> {
  const entry = await lstat(sourcePath)
  if (entry.isSymbolicLink()) {
    const rawTarget = await readlink(sourcePath)
    try {
      await symlink(rawTarget, targetPath)
      await rm(sourcePath, { force: true }).catch(() => undefined)
      return true
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        return false
      }
      throw error
    }
  }
  if (!entry.isFile()) {
    return false
  }
  try {
    await link(sourcePath, targetPath)
    await rm(sourcePath, { force: true }).catch(() => undefined)
    return true
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') {
      return false
    }
    if (!code || !HARDLINK_FALLBACK_CODES.has(code)) {
      throw error
    }
  }
  const bytes = await readFile(sourcePath)
  try {
    await writeFile(targetPath, bytes, { flag: 'wx', mode: 0o600 })
    if (process.platform !== 'win32') {
      await chmod(targetPath, entry.mode & 0o777).catch(() => undefined)
    }
    await rm(sourcePath, { force: true }).catch(() => undefined)
    return true
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}

export async function restoreStashedOrAnnotateError(
  stashedPath: string,
  targetPath: string,
  originalError: unknown
): Promise<never> {
  const restored = await moveIntoEmptyPath(stashedPath, targetPath).catch(() => false)
  if (!restored) {
    const message = originalError instanceof Error ? originalError.message : String(originalError)
    throw new Error(
      `${message} Could not restore the displaced file to ${targetPath} without replacing the current occupant; preserved at ${stashedPath}.`,
      { cause: originalError }
    )
  }
  throw originalError
}
