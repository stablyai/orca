import { randomUUID } from 'node:crypto'
import {
  lstat,
  realpath,
  mkdir,
  readFile,
  writeFile,
  stat,
  chmod,
  rm,
  link
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import {
  assertGuardedFileCurrent,
  ConcurrentFileEditError
} from '../../../filesystem/concurrent-file-edit-guard'
import { observeFilePublication } from '../../../filesystem/file-content-observation'
import { isReplaceableReadOnlyBackup } from '../../../filesystem/rolling-file-backup'
import { recordHookConfigWriteFailure } from './hook-config-failure'

function isErrorCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  )
}

async function resolveWritePath(configPath: string): Promise<string> {
  const linkInfo = await lstat(configPath).catch((error: unknown) => {
    if (isErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  })
  return linkInfo?.isSymbolicLink() ? realpath(configPath) : configPath
}

export type WriteHooksJsonAsyncOptions = {
  serialized?: string
  expectedRaw?: string | null
  shouldContinue?: () => boolean
}

export async function writeHooksJsonAsync(
  configPath: string,
  config: Record<string, unknown>,
  options?: WriteHooksJsonAsyncOptions
): Promise<void> {
  try {
    await writeHooksJsonAtomically(configPath, config, options)
  } catch (error) {
    recordHookConfigWriteFailure(configPath, error)
  }
}

async function publishNewFileAtomically(
  configPath: string,
  tmp: string,
  writePath: string,
  serialized: string,
  mode: number,
  tmpMode: number | undefined
): Promise<void> {
  // Hard-linking a staged file creates writePath atomically without overwriting a racing creator.
  try {
    await link(tmp, writePath)
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      throw new ConcurrentFileEditError(configPath)
    }
    if (!isErrorCode(error, 'EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS')) {
      throw error
    }
    try {
      await writeFile(writePath, serialized, { encoding: 'utf8', mode: tmpMode, flag: 'wx' })
      if (process.platform !== 'win32') {
        await chmod(writePath, mode)
      }
    } catch (createError) {
      if (isErrorCode(createError, 'EEXIST')) {
        throw new ConcurrentFileEditError(configPath)
      }
      throw createError
    }
  }
}

async function writeHooksJsonAtomically(
  configPath: string,
  config: Record<string, unknown>,
  options?: WriteHooksJsonAsyncOptions
): Promise<void> {
  let writePath: string
  try {
    writePath = await resolveWritePath(configPath)
  } catch (error) {
    if (options?.expectedRaw !== undefined && isErrorCode(error, 'ENOENT')) {
      throw new ConcurrentFileEditError(configPath)
    }
    throw error
  }
  const serialized = options?.serialized ?? `${JSON.stringify(config, null, 2)}\n`
  const original = await readFile(writePath, 'utf8').catch((error: unknown) => {
    if (isErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  })
  if (options?.shouldContinue && !options.shouldContinue()) {
    return
  }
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
            isErrorCode(error, 'ENOENT') ? null : undefined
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
  let mode = 0o600
  if (original !== null) {
    try {
      mode = (await stat(writePath)).mode & 0o777
    } catch (error) {
      if (options?.expectedRaw !== undefined && isErrorCode(error, 'ENOENT')) {
        throw new ConcurrentFileEditError(configPath)
      }
      throw error
    }
  }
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
    const backupLink =
      original !== null
        ? await lstat(backup).catch((error: unknown) => {
            if (isErrorCode(error, 'ENOENT')) {
              return null
            }
            throw error
          })
        : null
    if (backupLink?.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlinked backup: ${backup}`)
    }
    if (original !== null) {
      const priorBytes = typeof options?.expectedRaw === 'string' ? options.expectedRaw : original
      await writeFile(backupTmp, priorBytes, { encoding: 'utf8', mode: tmpMode, flag: 'wx' })
      if (process.platform !== 'win32') {
        await chmod(backupTmp, mode)
      }
    }
    if (options?.expectedRaw === null) {
      await assertCurrent()
      if (options.shouldContinue && !options.shouldContinue()) {
        return
      }
      await publishNewFileAtomically(configPath, tmp, writePath, serialized, mode, tmpMode)
    } else {
      const published = await renameFileWithWindowsRetryAsync(tmp, writePath, async () => {
        await assertCurrent()
        return options?.shouldContinue ? options.shouldContinue() : true
      })
      if (!published) {
        return
      }
    }
    observeFilePublication(writePath, serialized)
    // Promote .bak only after hooks.json publishes so a failed or aborted write leaves .bak intact.
    if (original !== null) {
      if (process.platform === 'win32' && isReplaceableReadOnlyBackup(backupLink)) {
        await chmod(backup, 0o666)
      }
      await renameFileWithWindowsRetryAsync(backupTmp, backup)
    }
  } finally {
    await Promise.all([
      rm(tmp, { force: true }).catch(() => undefined),
      rm(backupTmp, { force: true }).catch(() => undefined)
    ])
  }
}
