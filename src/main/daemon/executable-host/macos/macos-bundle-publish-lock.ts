import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { hasErrorCode } from '../../../../shared/errors/errno-code'

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
    return code === 'EPERM'
  }
}

/** Whether `name` belongs to a publisher that exited without releasing the lock. */
export const isDeadOwner = (name: string): boolean =>
  /^\d+\./.test(name) && !isProcessAlive(Number.parseInt(name, 10))

/** Moves a path away for deletion; rejects, leaving it alone, once another process took the lock. */
type DiscardPath = (path: string) => Promise<void>

/**
 * Serializes bundle copy publication across processes. The lock is held while `lockDir` contains the
 * owner's uniquely named folder, so taking over or releasing can only ever remove that one owner.
 */
export async function withMacBundlePublishLock<T>(
  lockDir: string,
  signal: AbortSignal,
  fn: (discard: DiscardPath) => Promise<T>,
  timeoutMs = 15_000
): Promise<T> {
  const owner = `${process.pid}.${randomUUID()}`
  // With a .lock ending, the unused-copy cleanup leaves it alone while the pid in `owner` is alive.
  const candidate = `${lockDir}.${owner}.lock`
  const removeOwner = async (name: string): Promise<void> => {
    const removed = `${lockDir}.${name}`
    await rename(join(lockDir, name), removed).catch(() => {})
    await rm(removed, { recursive: true, force: true }).catch(() => {})
  }
  let observed = ''
  let deadline = 0
  while (true) {
    if (signal.aborted) {
      throw new Error('Aborted while waiting for macOS bundle publish lock')
    }
    try {
      await mkdir(join(candidate, owner), { recursive: true, mode: 0o700 })
      // Atomic, and only succeeds when lockDir is missing or empty.
      await rename(candidate, lockDir)
      break
    } catch (error) {
      // Not kept while waiting: nothing would clean it up if this process were killed.
      await rm(candidate, { recursive: true, force: true }).catch(() => {})
      if (!hasErrorCode(error, 'ENOTEMPTY') && !hasErrorCode(error, 'EEXIST')) {
        throw error
      }
    }
    const owners = await readdir(lockDir).catch((): string[] => [])
    if (owners.join() !== observed) {
      observed = owners.join()
      deadline = Date.now() + timeoutMs
    }
    const expired = Date.now() >= deadline
    const abandoned = owners.filter((name) => expired || isDeadOwner(name))
    await Promise.all(abandoned.map(removeOwner))
    await new Promise((r) => setTimeout(r, 40))
  }
  try {
    return await fn((path) => rename(path, join(lockDir, owner, 'discarded')))
  } finally {
    await removeOwner(owner)
    await rmdir(lockDir).catch(() => {})
  }
}
