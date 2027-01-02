// Promotion waits for the store lock; GC skips busy stores rather than queuing behind installs.
import { randomUUID } from 'node:crypto'
import { ORCAD_RUNTIMES_DIRNAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { RemoteInstallTransport } from '../remote-install-transport'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { execHostCommand } from '../../../ssh/remote-exec/remote-host-exec'
import { isUnconfirmedSshCommandTermination } from '../../../ssh/remote-exec/remote-exec-command'
import {
  acquireInstallLock,
  INSTALL_LOCK_STALE_MS,
  INSTALL_LOCK_STALE_SECONDS
} from '../install-lock/remote-install-lock'
import {
  tryCreateInstallLockCommand,
  type InstallLockOwnerFile
} from '../install-lock/remote-install-lock-commands'
import { stealInstallLock } from '../install-lock/remote-install-lock-steal'
import { RELAY_REMOTE_DIR } from '../remote-install-root'
import { removeOwnedInstallLockCommand } from '../install-lock/remote-install-lock-owner-commands'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'

export const RUNTIME_STORE_LOCK_NAME = '.store-lock'
// Owner tokens prevent late releases from deleting successor locks.
const RUNTIME_STORE_LOCK_OWNER_FILENAME = '.holder'

export type HeldRuntimeStoreLock = {
  /** Host-side release keeps the lock with work that outlives its client's timeout or channel. */
  releasedByHostOnExit(command: string): string
}

export function remoteNodeRuntimeStoreDir(host: RemoteHostPlatform, remoteHome: string): string {
  return joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR, ORCAD_RUNTIMES_DIRNAME)
}

function lockDir(host: RemoteHostPlatform, storeDir: string): string {
  return joinRemotePath(host, storeDir, RUNTIME_STORE_LOCK_NAME)
}

function posixReleaseOwnedLockCommand(
  host: RemoteHostPlatform,
  lock: string,
  owner: InstallLockOwnerFile
): string {
  const ownerPath = quotePosixShell(joinRemotePath(host, lock, owner.fileName))
  return `[ "$(cat ${ownerPath} 2>/dev/null)" = ${quotePosixShell(owner.token)} ] && rm -rf ${quotePosixShell(lock)}`
}

function heldLock(
  host: RemoteHostPlatform,
  storeDir: string,
  owner: InstallLockOwnerFile
): HeldRuntimeStoreLock {
  return {
    releasedByHostOnExit: (command) => {
      if (isWindowsRemoteHost(host)) {
        throw new Error('The runtime store lock is released by the host only on POSIX hosts.')
      }
      // Ignore hangups and capture output so release precedes writes to a potentially closed channel.
      return (
        `trap '' HUP PIPE; orca_store_out=$(${command}); orca_store_status=$?; ` +
        `${posixReleaseOwnedLockCommand(host, lockDir(host, storeDir), owner)}; ` +
        `printf '%s\\n' "$orca_store_out"; exit $orca_store_status`
      )
    }
  }
}

async function releaseRuntimeStoreLock(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  owner: InstallLockOwnerFile
): Promise<void> {
  const windows = isWindowsRemoteHost(host)
  const lock = lockDir(host, storeDir)
  // Host-side release may already have allowed a successor to acquire the lock.
  const command = windows
    ? removeOwnedInstallLockCommand(host, lock, owner)
    : `${posixReleaseOwnedLockCommand(host, lock, owner)} || true`
  await execHostCommand(conn.cleanupTransport ?? conn, host, command).catch((error) => {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
  })
}

/** A failed create may have taken the lock before its answer was lost. */
async function releaseUnansweredStoreLock(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  owner: InstallLockOwnerFile,
  attempt: { startedAt: number; signal?: AbortSignal }
): Promise<void> {
  // From here on our token may sit on a successor's lock, and our own lock is up for takeover anyway.
  if (Date.now() - attempt.startedAt >= INSTALL_LOCK_STALE_MS) {
    return
  }
  if (conn.cleanupTransport) {
    return releaseRuntimeStoreLock(conn, host, storeDir, owner)
  }
  // Windows creates never accept an own lock, so a failed wait there releases nothing.
  if (!isWindowsRemoteHost(host)) {
    const released = releaseRuntimeStoreLock(conn, host, storeDir, owner).catch(() => {})
    // A cancel doesn't wait for a silent host; the release goes on by itself.
    await waitForPromiseWithSignal(released, attempt.signal).catch(() => {})
  }
}

/** Attempt once; only stale or previous-boot locks permit takeover. */
async function tryAcquireRuntimeStoreLock(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  owner: InstallLockOwnerFile,
  signal?: AbortSignal
): Promise<boolean> {
  const lock = lockDir(host, storeDir)
  const startedAt = Date.now()
  signal?.throwIfAborted()
  try {
    // Uncancellable where it can be: killed between its mkdir and owner write, a create or
    // takeover would leave a lock no owner check can release.
    const lockConn = conn.cleanupTransport ?? conn
    const lockOptions = conn.cleanupTransport ? {} : { signal }
    const created = await execHostCommand(
      lockConn,
      host,
      tryCreateInstallLockCommand(host, lock, owner),
      lockOptions
    )
    if (created.trim().endsWith('OK')) {
      return true
    }
    const stolen = await stealInstallLock(lockConn, host, lock, INSTALL_LOCK_STALE_SECONDS, {
      owner,
      ...lockOptions
    })
    return stolen.trim().endsWith('OK')
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    await releaseUnansweredStoreLock(conn, host, storeDir, owner, { startedAt, signal })
    signal?.throwIfAborted()
    return false
  }
}

function newOwner(): InstallLockOwnerFile {
  return { fileName: RUNTIME_STORE_LOCK_OWNER_FILENAME, token: randomUUID() }
}

async function runHoldingLock<T>(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  owner: InstallLockOwnerFile,
  task: (held: HeldRuntimeStoreLock) => Promise<T>
): Promise<T> {
  let value: T
  try {
    value = await task(heldLock(host, storeDir, owner))
  } catch (error) {
    // Unconfirmed remote work may still need the lock.
    if (!isUnconfirmedSshCommandTermination(error)) {
      await releaseRuntimeStoreLock(conn, host, storeDir, owner)
    }
    throw error
  }
  await releaseRuntimeStoreLock(conn, host, storeDir, owner)
  return value
}

export async function withRuntimeStoreLock<T>(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  task: (held: HeldRuntimeStoreLock) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const owner = newOwner()
  const startedAt = Date.now()
  await acquireInstallLock(conn, storeDir, host, {
    signal,
    lockName: RUNTIME_STORE_LOCK_NAME,
    relayGcClaim: false,
    owner,
    acceptOwn: true
  }).catch(async (error) => {
    if (!isUnconfirmedSshCommandTermination(error)) {
      await releaseUnansweredStoreLock(conn, host, storeDir, owner, { startedAt, signal })
    }
    throw error
  })
  return runHoldingLock(conn, host, storeDir, owner, task)
}

/** Skip busy stores instead of waiting; return null. */
export async function tryWithRuntimeStoreLock<T>(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<{ value: T } | null> {
  const owner = newOwner()
  if (!(await tryAcquireRuntimeStoreLock(conn, host, storeDir, owner, signal))) {
    return null
  }
  return { value: await runHoldingLock(conn, host, storeDir, owner, task) }
}
