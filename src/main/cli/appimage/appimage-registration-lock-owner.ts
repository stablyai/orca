import { readdir, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readManagedHookProcessIdentity } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'

const OWNER_FILE_PREFIX = 'owner '
const OWNER_RECHECK_MS = 500
// linux:<pid namespace>:<boot id>:<start ticks>
const OWNER_PATTERN = /^(\d+) (linux:pid:\[\d+\]:[\da-f-]{36}:)(\d+)$/

type LockOwner = { pid: number; system: string; startTicks: string }

function parseOwner(text: string): LockOwner | null {
  const [, pid, system, startTicks] = OWNER_PATTERN.exec(text.trim()) ?? []
  return pid && system && startTicks ? { pid: Number(pid), system, startTicks } : null
}

/** Null where a later process couldn't check it; such a lock only goes stale by age. */
export async function describeLockOwner(): Promise<string | null> {
  if (process.platform !== 'linux') {
    return null
  }
  const owner = `${process.pid} ${await readManagedHookProcessIdentity(process.pid)}`
  return parseOwner(owner) ? owner : null
}

export async function recordLockOwner(lockPath: string, owner: string | null): Promise<void> {
  if (!owner) {
    return
  }
  try {
    const { atime, mtime } = await stat(lockPath)
    await writeFile(join(lockPath, `${OWNER_FILE_PREFIX}${owner}`), '', { mode: 0o600 })
    // The lock counts as tampered with when its folder's time changes.
    await utimes(lockPath, atime, mtime)
  } catch {
    // Without an owner the lock only goes stale by age.
  }
}

/** The file of an owner that has certainly ended. Its name holds the whole identity, so no later lock has the same one. */
async function findEndedOwnerFile(lockPath: string, self: LockOwner): Promise<string | null> {
  const [name, ...others] = await readdir(lockPath)
  const owner = name?.startsWith(OWNER_FILE_PREFIX)
    ? parseOwner(name.slice(OWNER_FILE_PREFIX.length))
    : null
  // Another boot or PID namespace says nothing about that process.
  if (!owner || others.length > 0 || owner.system !== self.system) {
    return null
  }
  const identity = await readManagedHookProcessIdentity(owner.pid)
  const running = identity === null ? null : parseOwner(`${owner.pid} ${identity}`)
  const isGone =
    identity === null ||
    (running?.system === owner.system && running.startTicks !== owner.startTicks)
  return isGone ? join(lockPath, name) : null
}

/** Removes a lock whose recorded owner has ended, such as an app that restarted while unpacking. */
export async function releaseLockOfEndedOwner(
  lockPath: string,
  selfOwner: string | null
): Promise<void> {
  const self = selfOwner ? parseOwner(selfOwner) : null
  if (!self) {
    return
  }
  try {
    const ownerFile = await findEndedOwnerFile(lockPath, self)
    if (ownerFile) {
      // Only one process can unlink it, and never a successor's. Without it, nobody else frees this lock early.
      await unlink(ownerFile)
      await rmdir(lockPath)
    }
  } catch {
    // The ordinary wait for the lock still applies.
  }
}

/** Repeats the check until the returned stop: an updated app starts while the old one is still quitting. */
export async function watchForEndedLockOwner(
  lockPath: string,
  selfOwner: string | null
): Promise<() => void> {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = async (): Promise<void> => {
    await releaseLockOfEndedOwner(lockPath, selfOwner)
    if (!stopped) {
      timer = setTimeout(() => void check(), OWNER_RECHECK_MS)
      timer.unref?.()
    }
  }
  if (selfOwner) {
    await check()
  }
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
