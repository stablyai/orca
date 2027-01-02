import { readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { lock } from '#shared/filesystem/file-lock'
import { readManagedHookProcessIdentity } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'

const OWNER_FILE_NAME = 'owner'
const RELEASE_GUARD_STALE_MS = 10_000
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
    await writeFile(join(lockPath, OWNER_FILE_NAME), owner, { mode: 0o600 })
    // The lock counts as tampered with when its folder's time changes.
    await utimes(lockPath, atime, mtime)
  } catch {
    // Without an owner the lock only goes stale by age.
  }
}

async function isOwnerGone(lockPath: string, self: LockOwner): Promise<boolean> {
  const text = await readFile(join(lockPath, OWNER_FILE_NAME), 'utf8').catch(() => '')
  const owner = parseOwner(text)
  // Another boot or PID namespace says nothing about that process.
  if (!owner || owner.system !== self.system) {
    return false
  }
  const identity = await readManagedHookProcessIdentity(owner.pid)
  if (identity === null) {
    return true
  }
  const running = parseOwner(`${owner.pid} ${identity}`)
  return running?.system === owner.system && running.startTicks !== owner.startTicks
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
    if (!(await isOwnerGone(lockPath, self))) {
      return
    }
    // One at a time, and checked again, so nobody removes the lock that a successor just took.
    const release = await lock(`${lockPath}.release`, {
      stale: RELEASE_GUARD_STALE_MS,
      retries: { retries: 20, factor: 1, minTimeout: 50 }
    })
    try {
      if (await isOwnerGone(lockPath, self)) {
        await rm(lockPath, { recursive: true, force: true })
      }
    } finally {
      await release()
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
