import {
  rethrowFileWriteError,
  tagFileWriteStep,
  type FileWriteStep
} from '../../../filesystem/file-write-error'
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
  rename
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import {
  assertGuardedFileCurrent,
  ConcurrentFileEditError
} from '../../../filesystem/concurrent-file-edit-guard'
import { observeFilePublication } from '../../../filesystem/file-content-observation'
import { fileIdentityKey } from '../../../filesystem/file-identity-key'
import { isReplaceableReadOnlyBackup } from '../../../filesystem/rolling-file-backup'
import { isBlankFileContent } from '#shared/file-content/blank-file-content'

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

/** A linked file's target, so replacing it keeps the link; a broken link throws. */
export async function resolveLinkedWritePath(configPath: string): Promise<string> {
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
  const resolved = await resolveLinkedWritePath(configPath).catch(() => configPath)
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
  /** Replace a symlink with a file of its own instead of writing to its target. */
  replaceLink?: boolean
}

export async function writeHooksJsonAsync(
  configPath: string,
  config: Record<string, unknown>,
  options?: WriteHooksJsonAsyncOptions
): Promise<void> {
  await withHooksJsonPathLock(configPath, () =>
    writeHooksJsonAtomically(configPath, config, options)
  )
}

async function publishNewFileAtomically(
  configPath: string,
  tmp: string,
  writePath: string,
  shouldContinue?: () => boolean
): Promise<boolean> {
  if (shouldContinue && !shouldContinue()) {
    return false
  }
  // Hard-linking a staged file creates writePath atomically without touching or removing live paths.
  try {
    await link(tmp, writePath)
    return true
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      throw new ConcurrentFileEditError(configPath)
    }
    throw tagFileWriteStep(error, 'replace')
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
        throw tagFileWriteStep(error, 'replace')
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
    writePath = options?.replaceLink ? configPath : await resolveLinkedWritePath(configPath)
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
    const currentPath = options?.replaceLink
      ? configPath
      : await resolveLinkedWritePath(configPath).catch(() => null)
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
  try {
    await mkdir(dirname(writePath), { recursive: true })
  } catch (error) {
    throw tagFileWriteStep(error, 'folder')
  }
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
  // Any blank file (0-byte, whitespace or a crash's NULs, #18766) never replaces the last good backup.
  const backupSource = original !== null && isBlankFileContent(original) ? null : originalBuffer
  const tmp = `${writePath}.${randomUUID()}.tmp`
  const backup = `${writePath}.bak`
  const backupTmp = `${backup}.${randomUUID()}.tmp`
  let step: FileWriteStep | undefined
  try {
    // Windows read-only mode could prevent deleting a failed temporary write.
    const tmpMode = process.platform === 'win32' ? undefined : mode
    step = 'temp'
    await writeFile(tmp, serialized, { encoding: 'utf8', mode: tmpMode, flag: 'wx' })
    if (process.platform !== 'win32') {
      await chmod(tmp, mode)
    }
    step = 'backup'
    const backupLink =
      backupSource !== null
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
    if (backupSource !== null) {
      await writeFile(backupTmp, backupSource, { mode: tmpMode, flag: 'wx' })
      if (process.platform !== 'win32') {
        await chmod(backupTmp, mode)
      }
    }
    step = undefined
    let published: boolean
    if (options?.expectedRaw === null) {
      await assertCurrent()
      published = await publishNewFileAtomically(configPath, tmp, writePath, options.shouldContinue)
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
    // Promote .bak only after hooks.json publishes; backup errors must not report a failed live write.
    if (backupSource !== null) {
      try {
        if (process.platform === 'win32' && isReplaceableReadOnlyBackup(backupLink)) {
          await chmod(backup, 0o666)
        }
        await renameFileWithWindowsRetryAsync(backupTmp, backup)
      } catch (backupError) {
        console.warn(`[agent-hooks] Failed to rotate backup ${backup}:`, backupError)
      }
    }
  } catch (error) {
    rethrowFileWriteError(step ? tagFileWriteStep(error, step) : error, writePath)
  } finally {
    await Promise.all([
      rm(tmp, { force: true }).catch(() => undefined),
      rm(backupTmp, { force: true }).catch(() => undefined)
    ])
  }
}
