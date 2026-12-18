import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { removeManagedHookLock } from './managed-hook-lock-claims'
import {
  cleanupManagedHookLockFiles,
  deactivateManagedHookLockOwner,
  inspectManagedHookLock,
  isManagedHookLockOwnerActive,
  tryCreateManagedHookLock,
  type ManagedHookLockOwner
} from './managed-hook-lock-records'
import {
  managedHookProcessChanged,
  readManagedHookHostIdentity,
  readManagedHookProcessIdentity,
  sameLinuxPidNamespace
} from './managed-hook-owner-identity'

const LOCK_WAIT_TIMEOUT_MS = 10_000
const LOCK_RETRY_MS = 20

type InstallLock = {
  assertOwned: () => Promise<void>
  release: () => Promise<void>
}

type InstallLockOptions = {
  waitTimeoutMs?: number
  startedAt?: string | null
  canReclaim?: (owner: ManagedHookLockOwner) => Promise<boolean>
}

async function abandonedLock(
  owner: ManagedHookLockOwner,
  processIdentity: string,
  canReclaim: InstallLockOptions['canReclaim']
): Promise<boolean> {
  // Neither a missing PID nor different start ticks in another namespace prove abandonment.
  if (
    canReclaim &&
    process.platform === 'linux' &&
    !sameLinuxPidNamespace(owner.processIdentity, processIdentity)
  ) {
    return false
  }
  if (owner.pid === process.pid) {
    if (isManagedHookLockOwnerActive(owner.token)) {
      return false
    }
    if (owner.processIdentity === processIdentity) {
      return true
    }
  }
  if (canReclaim) {
    return await canReclaim(owner)
  }
  const current = await readManagedHookProcessIdentity(owner.pid)
  if (current === undefined) {
    throw new Error('Could not verify the managed-hook lock owner process')
  }
  return managedHookProcessChanged(owner.processIdentity, current)
}

async function releaseInstallLock(
  lockPath: string,
  lockParent: string,
  owner: ManagedHookLockOwner,
  hostIdentity: string,
  processIdentity: string
): Promise<void> {
  try {
    const removal = await removeManagedHookLock(
      lockPath,
      lockParent,
      owner,
      hostIdentity,
      processIdentity
    )
    if (removal !== 'removed') {
      console.warn(`[agent-hooks] Failed to release managed-hook install lock: ${removal}`)
    }
  } catch (error) {
    console.warn('[agent-hooks] Failed to release managed-hook install lock', error)
  } finally {
    deactivateManagedHookLockOwner(owner.token)
  }
}

async function acquireInstallLock(
  home: string,
  signal?: AbortSignal,
  suppliedHostIdentity?: string,
  { waitTimeoutMs = LOCK_WAIT_TIMEOUT_MS, startedAt, canReclaim }: InstallLockOptions = {}
): Promise<InstallLock> {
  const lockParent = join(home, '.orca')
  const lockPath = join(lockParent, 'managed-hook-install.lock')
  await mkdir(lockParent, { recursive: true })
  const hostIdentity = suppliedHostIdentity ?? (await readManagedHookHostIdentity())
  await cleanupManagedHookLockFiles(lockParent, hostIdentity)
  const processIdentity = await readManagedHookProcessIdentity(process.pid)
  if (typeof processIdentity !== 'string') {
    throw new Error('Could not identify the managed-hook installer process')
  }
  const deadline = Date.now() + waitTimeoutMs

  while (true) {
    signal?.throwIfAborted()
    const owner = await tryCreateManagedHookLock(
      lockParent,
      lockPath,
      hostIdentity,
      processIdentity,
      startedAt
    )
    if (owner) {
      return {
        async assertOwned() {
          const current = await inspectManagedHookLock(lockPath)
          if (current.kind !== 'owned' || current.owner.token !== owner.token) {
            throw new Error(`Lost ownership of ${lockPath}`)
          }
        },
        release: () =>
          releaseInstallLock(lockPath, lockParent, owner, hostIdentity, processIdentity)
      }
    }

    const state = await inspectManagedHookLock(lockPath)
    if (state.kind === 'unknown') {
      // Never steal unverifiable legacy locks; fail fast rather than delay best-effort installation.
      throw new Error('Managed-hook install lock has an unverifiable owner')
    }
    if (state.kind === 'owned' && state.owner.hostIdentity !== hostIdentity) {
      // Shared homes can span unrelated host PID namespaces.
      throw new Error('Managed-hook install lock belongs to another host')
    }

    if (state.kind === 'owned' && (await abandonedLock(state.owner, processIdentity, canReclaim))) {
      const removal = await removeManagedHookLock(
        lockPath,
        lockParent,
        state.owner,
        hostIdentity,
        processIdentity
      )
      if (removal === 'removed') {
        if (Date.now() >= deadline) {
          throw new Error('Timed out waiting for another managed-hook install to finish')
        }
        continue
      }
      if (removal === 'foreign') {
        throw new Error('Managed-hook install lock recovery belongs to another host')
      }
      if (removal === 'unverifiable') {
        throw new Error('Managed-hook install lock has an unverifiable recovery claim')
      }
    }
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for another managed-hook install to finish')
    }
    try {
      await delay(LOCK_RETRY_MS, undefined, { signal })
    } catch (error) {
      // timers/promises wraps the startup's cancellation reason in an AbortError.
      signal?.throwIfAborted()
      throw error
    }
  }
}

/** Serialize config merges across relay daemons that target the same account. */
export async function withManagedHookInstallLock<T>(
  home: string,
  signal: AbortSignal | undefined,
  run: (assertOwned: InstallLock['assertOwned']) => Promise<T>,
  hostIdentity?: string,
  options?: InstallLockOptions
): Promise<T> {
  const lock = await acquireInstallLock(home, signal, hostIdentity, options)
  try {
    signal?.throwIfAborted()
    return await run(lock.assertOwned)
  } finally {
    await lock.release()
  }
}
