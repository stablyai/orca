/** Low-level SQLite BEGIN EXCLUSIVE handle for the kernel-released runtime-owner lock. */
import { watch } from 'node:fs'
import { mkdir, open, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import process from 'node:process'
import type { DatabaseSync } from 'node:sqlite'
import { hasErrorCode } from '../../daemon/endpoint/identity/daemon-process-inspection'

export type RuntimeOwnerDirWatcher = {
  on(event: 'error', listener: (error: Error) => void): unknown
  close(): void
}

export type RuntimeOwnerDirWatchFn = (
  dirPath: string,
  options: { persistent: boolean },
  listener: (eventType: string, filename: string | Buffer | null) => void
) => RuntimeOwnerDirWatcher

export type OpenedOwnerLock = {
  db: DatabaseSync
  identity: { dev: bigint; ino: bigint }
  replacedDuringAcquire: boolean
}

function loadDatabaseSync(): typeof DatabaseSync {
  if (typeof process.getBuiltinModule !== 'function') {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  const sqlite: unknown = process.getBuiltinModule('node:sqlite')
  if (
    typeof sqlite !== 'object' ||
    sqlite === null ||
    !('DatabaseSync' in sqlite) ||
    typeof sqlite.DatabaseSync !== 'function'
  ) {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified DatabaseSync constructor on the node:sqlite builtin module.
  return sqlite.DatabaseSync as typeof DatabaseSync
}

export function isSqliteBusyError(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    (('errcode' in cause && cause.errcode === 5) ||
      ('code' in cause && cause.code === 'SQLITE_BUSY') ||
      cause.message.includes('database is locked'))
  )
}

export async function statOptionalBigInt(
  filePath: string
): Promise<{ dev: bigint; ino: bigint } | undefined> {
  try {
    const info = await stat(filePath, { bigint: true })
    return { dev: info.dev, ino: info.ino }
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return undefined
    }
    throw error
  }
}

/**
 * Exclusive SQLite transaction on `runtime-owner.sqlite`, which never holds data
 * and must never be unlinked: the OS releases it on any exit, SIGKILL included.
 */
export async function openRuntimeOwnerLock(
  userDataPath: string,
  lockPath: string
): Promise<OpenedOwnerLock> {
  await mkdir(userDataPath, { recursive: true })
  let before = await statOptionalBigInt(lockPath)
  if (before === undefined) {
    const handle = await open(lockPath, 'a', 0o600)
    await handle.close()
    before = await stat(lockPath, { bigint: true })
  }
  const DatabaseSyncCtor = loadDatabaseSync()
  const db = new DatabaseSyncCtor(lockPath)
  try {
    // Non-blocking lock check; acquireRuntimeOwnerLock handles retries asynchronously.
    db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;')
    const identity = await stat(lockPath, { bigint: true })
    return {
      db,
      identity: { dev: identity.dev, ino: identity.ino },
      replacedDuringAcquire: before.dev !== identity.dev || before.ino !== identity.ino
    }
  } catch (cause) {
    try {
      db.close()
    } catch {
      // Preserve original acquisition error.
    }
    throw cause
  }
}

/**
 * Event-driven inode watch on `lockPath`'s directory (zero idle timer wakeups).
 * Closing another descriptor for the same inode releases SQLite's POSIX locks, so stat by path only.
 */
export function closeOwnerDbQuietly(db: DatabaseSync): void {
  try {
    db.close()
  } catch {
    // Already closed.
  }
}

export function watchRuntimeOwnerLockInode(
  userDataPath: string,
  lockPath: string,
  expectedIdentity: { dev: bigint; ino: bigint },
  onLost: () => void,
  watchDir: RuntimeOwnerDirWatchFn = watch
): () => void {
  const lockFileName = basename(lockPath)
  let stopped = false
  let checking = false
  let pendingRecheck = false
  let watcher: RuntimeOwnerDirWatcher | null = null

  const stop = (): void => {
    stopped = true
    watcher?.close()
    watcher = null
  }

  const verify = (): void => {
    if (stopped) {
      return
    }
    if (checking) {
      pendingRecheck = true
      return
    }
    checking = true
    pendingRecheck = false
    void statOptionalBigInt(lockPath)
      .then((current) => {
        if (
          !stopped &&
          (current === undefined ||
            current.dev !== expectedIdentity.dev ||
            current.ino !== expectedIdentity.ino)
        ) {
          stop()
          onLost()
        }
      })
      .catch((error) => {
        console.error(`[runtime-owner] Could not verify lock inode at ${lockPath}:`, error)
        if (!stopped) {
          stop()
          onLost()
        }
      })
      .finally(() => {
        checking = false
        if (pendingRecheck && !stopped) {
          verify()
        }
      })
  }

  // Fail closed: callers must not run without active lock-replacement monitoring.
  watcher = watchDir(userDataPath, { persistent: false }, (_eventType, filename) => {
    if (!filename || filename.toString() === lockFileName) {
      verify()
    }
  })
  watcher.on('error', (error) => {
    console.error(`[runtime-owner] Directory watch failed for ${lockPath}:`, error)
    if (!stopped) {
      stop()
      onLost()
    }
  })

  return stop
}
