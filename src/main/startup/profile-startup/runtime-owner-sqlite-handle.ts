/** Low-level SQLite BEGIN EXCLUSIVE handle for the kernel-released runtime-owner lock. */
import { mkdir, open, stat } from 'node:fs/promises'
import process from 'node:process'
import type { DatabaseSync } from 'node:sqlite'
import { hasErrorCode } from '../../daemon/endpoint/identity/daemon-process-inspection'

export type OpenedOwnerLock = {
  db: DatabaseSync
  identity: { dev: bigint; ino: bigint }
  replacedDuringAcquire: boolean
}

// Track actively held lock inodes so same-process file reads never open+close them and drop POSIX fcntl locks.
const heldRuntimeOwnerInodes = new Map<string, number>()

function inodeKey(identity: { dev: bigint; ino: bigint }): string {
  return `${identity.dev}:${identity.ino}`
}

export function trackHeldRuntimeOwnerInode(identity: { dev: bigint; ino: bigint }): () => void {
  const key = inodeKey(identity)
  heldRuntimeOwnerInodes.set(key, (heldRuntimeOwnerInodes.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const count = (heldRuntimeOwnerInodes.get(key) ?? 0) - 1
    if (count <= 0) {
      heldRuntimeOwnerInodes.delete(key)
    } else {
      heldRuntimeOwnerInodes.set(key, count)
    }
  }
}

/** Path-only stat check (never opens a descriptor) to guard same-process reads from dropping POSIX locks. */
export async function isHeldRuntimeOwnerLockPath(filePath: string): Promise<boolean> {
  if (heldRuntimeOwnerInodes.size === 0) {
    return false
  }
  try {
    const info = await statOptionalBigInt(filePath)
    return info !== undefined && heldRuntimeOwnerInodes.has(inodeKey(info))
  } catch {
    return false
  }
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
