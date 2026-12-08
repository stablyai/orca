import { randomUUID } from 'node:crypto'
import { chmod, link, lstat, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
    if (errorCode(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}

export async function restoreStashedOrAnnotateError(
  stashedPath: string,
  targetPath: string,
  originalError: unknown,
  onRestored?: () => Promise<void>
): Promise<never> {
  const restored = await moveIntoEmptyPath(stashedPath, targetPath).catch(() => false)
  if (!restored) {
    const message = originalError instanceof Error ? originalError.message : String(originalError)
    throw new Error(
      `${message} Could not restore the displaced file to ${targetPath} without replacing the current occupant; preserved at ${stashedPath}.`,
      { cause: originalError }
    )
  }
  if (onRestored) {
    await onRestored().catch(() => undefined)
  }
  throw originalError
}

// Atomically move the path aside before inspecting so a concurrent replacement is never deleted.
export async function rollbackPlacedEntryOrThrow(
  targetPath: string,
  originalError: unknown,
  shouldDelete: (displacedPath: string) => Promise<boolean>
): Promise<never> {
  const rollbackPath = join(
    dirname(targetPath),
    `.orca-rollback.${process.pid}.${randomUUID()}.tmp`
  )
  try {
    await rename(targetPath, rollbackPath)
  } catch {
    throw originalError
  }
  let safeToDelete = false
  try {
    safeToDelete = await shouldDelete(rollbackPath)
  } catch {
    safeToDelete = false
  }
  if (safeToDelete) {
    await rm(rollbackPath, { force: true }).catch(() => undefined)
    throw originalError
  }
  const restored = await moveIntoEmptyPath(rollbackPath, targetPath).catch(() => false)
  if (!restored) {
    const message = originalError instanceof Error ? originalError.message : String(originalError)
    throw new Error(`${message} Preserved concurrent replacement at ${rollbackPath}.`, {
      cause: originalError
    })
  }
  throw originalError
}
