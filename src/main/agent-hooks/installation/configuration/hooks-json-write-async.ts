import { randomUUID } from 'node:crypto'
import { lstat, realpath, mkdir, readFile, writeFile, stat, chmod, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  copyFileWithWindowsRetryAsync,
  renameFileWithWindowsRetryAsync
} from '../../../../shared/file-write/windows-retry-file-operations'
import {
  assertGuardedFileCurrent,
  ConcurrentFileEditError
} from '../../../filesystem/concurrent-file-edit-guard'
import { observeFilePublication } from '../../../filesystem/file-content-observation'
import { isReplaceableReadOnlyBackup } from '../../../filesystem/rolling-file-backup'
import { recordHookConfigWriteFailure } from './hook-config-failure'

async function resolveWritePath(configPath: string): Promise<string> {
  const link = await lstat(configPath).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  return link?.isSymbolicLink() ? realpath(configPath) : configPath
}

export async function writeHooksJsonAsync(
  configPath: string,
  config: Record<string, unknown>,
  options?: { serialized?: string; expectedRaw?: string | null }
): Promise<void> {
  try {
    await writeHooksJsonAtomically(configPath, config, options)
  } catch (error) {
    recordHookConfigWriteFailure(configPath, error)
  }
}

async function writeHooksJsonAtomically(
  configPath: string,
  config: Record<string, unknown>,
  options?: { serialized?: string; expectedRaw?: string | null }
): Promise<void> {
  const writePath = await resolveWritePath(configPath)
  const serialized = options?.serialized ?? `${JSON.stringify(config, null, 2)}\n`
  const original = await readFile(writePath, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (original === serialized) {
    return
  }
  const assertCurrent = async (): Promise<void> => {
    assertGuardedFileCurrent(writePath)
    if (options?.expectedRaw === undefined) {
      return
    }
    const currentPath = await resolveWritePath(configPath).catch(() => null)
    const currentRaw =
      currentPath === writePath
        ? await readFile(writePath, 'utf8').catch((error: unknown) =>
            error instanceof Error && 'code' in error && error.code === 'ENOENT' ? null : undefined
          )
        : undefined
    if (currentRaw !== options.expectedRaw) {
      throw new ConcurrentFileEditError(configPath)
    }
  }
  if (options?.expectedRaw !== undefined && original !== options.expectedRaw) {
    throw new ConcurrentFileEditError(configPath)
  }
  await mkdir(dirname(writePath), { recursive: true })
  const mode = original !== null ? (await stat(writePath)).mode & 0o777 : 0o600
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
    if (original !== null) {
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
      rm(backupTmp, { force: true }).catch(() => undefined)
    ])
  }
}
