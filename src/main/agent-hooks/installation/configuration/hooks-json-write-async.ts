import { AsyncLocalStorage } from 'node:async_hooks'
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
  link,
  open,
  rename
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import {
  assertGuardedFileCurrent,
  ConcurrentFileEditError
} from '../../../filesystem/concurrent-file-edit-guard'
import { observeFilePublication } from '../../../filesystem/file-content-observation'
import { fileIdentityKey } from '../../../filesystem/file-identity-key'
import { isReplaceableReadOnlyBackup } from '../../../filesystem/rolling-file-backup'
import { recordHookConfigWriteFailure } from './hook-config-failure'

const WINDOWS_RENAME_ATTEMPTS = 6
const pathWriteQueues = new Map<string, Promise<void>>()
const heldPathLocks = new AsyncLocalStorage<Set<string>>()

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

/** Serializes in-process async updates and removals targeting the same resolved hooks.json path. */
export async function withHooksJsonPathLock<T>(
  configPath: string,
  run: () => Promise<T>
): Promise<T> {
  const resolved = await resolveWritePath(configPath).catch(() => configPath)
  const lockKey = fileIdentityKey(resolved)
  const held = heldPathLocks.getStore()
  if (held?.has(lockKey)) {
    return await run()
  }
  const previous = pathWriteQueues.get(lockKey) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  pathWriteQueues.set(lockKey, tail)
  await previous
  const nextHeld = new Set(held)
  nextHeld.add(lockKey)
  try {
    return await heldPathLocks.run(nextHeld, run)
  } finally {
    release()
    if (pathWriteQueues.get(lockKey) === tail) {
      pathWriteQueues.delete(lockKey)
    }
  }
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
    await withHooksJsonPathLock(configPath, () =>
      writeHooksJsonAtomically(configPath, config, options)
    )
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
  tmpMode: number | undefined,
  shouldContinue?: () => boolean
): Promise<boolean> {
  if (shouldContinue && !shouldContinue()) {
    return false
  }
  // Hard-linking a staged file creates writePath atomically without overwriting a racing creator.
  try {
    await link(tmp, writePath)
    return true
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      throw new ConcurrentFileEditError(configPath)
    }
    if (!isErrorCode(error, 'EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS')) {
      throw error
    }
    if (shouldContinue && !shouldContinue()) {
      return false
    }
    let handle: Awaited<ReturnType<typeof open>>
    try {
      handle = await open(writePath, 'wx', tmpMode)
    } catch (createError) {
      if (isErrorCode(createError, 'EEXIST')) {
        throw new ConcurrentFileEditError(configPath)
      }
      throw createError
    }
    try {
      await handle.writeFile(serialized, 'utf8')
      if (process.platform !== 'win32') {
        await handle.chmod(mode)
      }
      await handle.close()
      return true
    } catch (writeError) {
      await handle.close().catch(() => undefined)
      await rm(writePath, { force: true }).catch(() => undefined)
      throw writeError
    }
  }
}

async function publishExistingFileAtomically(
  tmp: string,
  writePath: string,
  assertCurrent: () => Promise<void>,
  shouldContinue?: () => boolean
): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    await assertCurrent()
    // Synchronous check with zero await before starting rename so revocation wins.
    if (shouldContinue && !shouldContinue()) {
      return false
    }
    try {
      await rename(tmp, writePath)
      return true
    } catch (error) {
      const retryable =
        process.platform === 'win32' &&
        attempt < WINDOWS_RENAME_ATTEMPTS &&
        isErrorCode(error, 'EPERM', 'EACCES', 'EBUSY')
      if (!retryable) {
        throw error
      }
      await delay(attempt * 50)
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
  // Keep exact raw bytes for .bak so non-UTF-8 bytes are not replaced with U+FFFD.
  const originalBuffer = await readFile(writePath).catch((error: unknown) => {
    if (isErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  })
  const original = originalBuffer === null ? null : originalBuffer.toString('utf8')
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
  if (originalBuffer !== null) {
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
      originalBuffer !== null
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
    if (backupLink?.isDirectory()) {
      throw Object.assign(new Error(`EISDIR: backup path is a directory: ${backup}`), {
        code: 'EISDIR'
      })
    }
    if (originalBuffer !== null) {
      await writeFile(backupTmp, originalBuffer, { mode: tmpMode, flag: 'wx' })
      if (process.platform !== 'win32') {
        await chmod(backupTmp, mode)
      }
    }
    let published: boolean
    if (options?.expectedRaw === null) {
      await assertCurrent()
      published = await publishNewFileAtomically(
        configPath,
        tmp,
        writePath,
        serialized,
        mode,
        tmpMode,
        options.shouldContinue
      )
    } else {
      published = await publishExistingFileAtomically(
        tmp,
        writePath,
        assertCurrent,
        options?.shouldContinue
      )
    }
    if (!published) {
      return
    }
    observeFilePublication(writePath, serialized)
    // Promote .bak only after hooks.json publishes so a failed or aborted write leaves .bak intact.
    if (originalBuffer !== null) {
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
