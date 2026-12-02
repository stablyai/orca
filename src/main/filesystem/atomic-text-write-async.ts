import { randomUUID } from 'node:crypto'
import { lstat, realpath, mkdir, readFile, writeFile, stat, chmod, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  copyFileWithWindowsRetryAsync,
  renameFileWithWindowsRetryAsync
} from '../../shared/file-write/windows-retry-file-operations'
import { assertGuardedFileCurrent, ConcurrentFileEditError } from './concurrent-file-edit-guard'
import {
  observeFileContent,
  observeFilePublication,
  observeFileReadError
} from './file-content-observation'
import { isReplaceableReadOnlyBackup } from './rolling-file-backup'

import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

export async function resolveTextWritePath(configPath: string): Promise<string> {
  const link = await lstat(configPath).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  return link?.isSymbolicLink() ? realpath(configPath) : configPath
}

export async function readRawTextFile(filePath: string): Promise<string | null> {
  try {
    const buffer = await readFile(filePath)
    observeFileContent(filePath, buffer)
    return buffer.toString('utf8')
  } catch (error) {
    observeFileReadError(filePath, error)
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function writeTextAtomicallyAsync(
  configPath: string,
  serialized: string,
  options?: {
    expectedRaw?: string | null
    expectedWritePath?: string
    followSymlinks?: boolean
    backup?: boolean
    mode?: number
    beforePublish?: (writePath: string) => Promise<void>
  }
): Promise<void> {
  const resolvePath = (): Promise<string> =>
    options?.followSymlinks === false
      ? Promise.resolve(configPath)
      : resolveTextWritePath(configPath)
  const writePath = await resolvePath()
  const original = await readRawTextFile(writePath)
  if (options?.expectedWritePath !== undefined && options.expectedWritePath !== writePath) {
    throw new ConcurrentFileEditError(configPath)
  }
  if (options?.expectedRaw !== undefined && original !== options.expectedRaw) {
    throw new ConcurrentFileEditError(configPath)
  }
  if (original === serialized) {
    return
  }
  const assertCurrent = async (): Promise<void> => {
    await options?.beforePublish?.(writePath)
    assertGuardedFileCurrent(writePath)
    if (options?.expectedRaw === undefined) {
      return
    }
    const currentPath = await resolvePath().catch(() => null)
    const currentRaw = currentPath === writePath ? await readRawTextFile(writePath) : null
    if (currentPath !== writePath || currentRaw !== options.expectedRaw) {
      throw new ConcurrentFileEditError(configPath)
    }
  }
  await mkdir(dirname(writePath), { recursive: true })
  const mode = options?.mode ?? (original !== null ? (await stat(writePath)).mode & 0o777 : 0o600)
  const tmp = `${writePath}.${randomUUID()}.tmp`
  const backup = `${writePath}.bak`
  const backupTmp = `${backup}.${randomUUID()}.tmp`
  try {
    // Windows read-only mode could prevent deleting a failed temporary write.
    const tmpMode = process.platform === 'win32' ? undefined : mode
    await writeFile(tmp, serialized, { encoding: 'utf8', mode: tmpMode, flag: 'wx' })
    if (process.platform !== 'win32') {
      await chmod(tmp, mode)
    }
    if (original !== null && options?.backup !== false) {
      const backupLink = await lstat(backup).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null
        }
        throw error
      })
      if (backupLink?.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlinked backup: ${backup}`)
      }
      if (typeof options?.expectedRaw === 'string') {
        await writeFile(backupTmp, options.expectedRaw, {
          encoding: 'utf8',
          mode: tmpMode,
          flag: 'wx'
        })
        if (process.platform !== 'win32') {
          await chmod(backupTmp, mode)
        }
      } else {
        await copyFileWithWindowsRetryAsync(writePath, backupTmp)
        if (process.platform === 'win32') {
          // Why: copyFile keeps a read-only attribute, and Windows refuses to rename over a read-only file.
          await chmod(backupTmp, 0o666)
        }
      }
      if (process.platform === 'win32' && isReplaceableReadOnlyBackup(backupLink)) {
        await assertCurrent()
        await chmod(backup, 0o666)
      }
      await renameFileWithWindowsRetryAsync(backupTmp, backup, async () => {
        await assertCurrent()
        return true
      })
    }
    await renameFileWithWindowsRetryAsync(tmp, writePath, async () => {
      await assertCurrent()
      return true
    })
    observeFilePublication(writePath, serialized)
  } finally {
    await Promise.all([
      rm(tmp, { force: true }).catch(() => undefined),
      ...(options?.backup === false ? [] : [rm(backupTmp, { force: true }).catch(() => undefined)])
    ])
  }
}
