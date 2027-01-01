import type { RemoteInstallTransport } from '../remote-install-transport'
import { execHostCommand } from '../../../ssh/remote-exec/remote-host-exec'
import { REMOTE_INSTALL_TIMEOUT_MS } from '../remote-deploy-timing'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../../ssh/remote-exec/remote-exec-command'
import { isRelayGcClaimed, waitForRelayGcClaimRelease } from '../cleanup/remote-install-gc-claim'
import {
  acquireInstallLockParentCommand,
  lockAgeSecondsCommand,
  INSTALL_LOCK_UNWRITABLE_EXIT_CODE,
  tryCreateInstallLockCommand,
  type InstallLockOwnerFile
} from './remote-install-lock-commands'
import type { InstallLockExitedOwner } from './remote-install-lock-exited-owner'
import { stealInstallLock } from './remote-install-lock-steal'
import {
  tryTakeOverExitedHolder,
  type HolderTakeoverState
} from './remote-install-lock-holder-takeover'
import {
  getRemoteHostPlatform,
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import { removeRemoteTreeCommand } from '../../../ssh/remote-exec/ssh-remote-commands'
import { RELAY_INSTALL_LOCK_NAME } from '#shared/remote-runtime/relay/relay-install-lock-name'
import { removeOwnedInstallLockCommand } from './remote-install-lock-owner-commands'
import { isLocalInstallGateError } from './remote-install-local-gate'
import { installLockBusyError } from './remote-install-lock-errors'

export {
  RemoteInstallLockBusyError,
  RemoteInstallLockGcClaimBusyError
} from './remote-install-lock-errors'

const INSTALL_LOCK_POLL_MS = 1_000
// Fresh locks may become stale during our wait; infrequent rechecks permit recovery without an exec per poll.
const INSTALL_LOCK_STALE_RECHECK_MS = 60_000
// Give holders at least one full install step before the waiter gives up.
const INSTALL_LOCK_TIMEOUT_MS = REMOTE_INSTALL_TIMEOUT_MS
// A gone holder must read gone twice this far apart before takeover.
const INSTALL_LOCK_HOLDER_PROBE_MS = 5_000
// One extra poll past the second probe lets a zero-wait recovery confirm a gone holder once.
const INSTALL_LOCK_HOLDER_CONFIRM_WAIT_MS = INSTALL_LOCK_HOLDER_PROBE_MS + INSTALL_LOCK_POLL_MS
// A holder's step may outlive its timeout; leave room before takeover.
export const INSTALL_LOCK_STALE_MS = 20 * 60_000
export const INSTALL_LOCK_STALE_SECONDS = INSTALL_LOCK_STALE_MS / 1000
const DEFAULT_REMOTE_HOST = getRemoteHostPlatform('linux-x64')

async function unlessUnconfirmed<T>(work: Promise<T>, fallback: T): Promise<T> {
  try {
    return await work
  } catch (err) {
    if (isUnconfirmedSshCommandTermination(err) || isLocalInstallGateError(err)) {
      throw err
    }
    return fallback
  }
}

/** Null when the host did not answer with an age. */
async function readInstallLockAgeMs(
  conn: RemoteInstallTransport,
  lockDir: string,
  host: RemoteHostPlatform,
  signal?: AbortSignal
): Promise<number | null> {
  // Measure remotely to avoid client clock skew making live locks look stale.
  const out = await unlessUnconfirmed(
    execHostCommand(conn, host, lockAgeSecondsCommand(host, lockDir), { signal }),
    ''
  )
  const ageSec = Number.parseInt(out.trim(), 10)
  return Number.isFinite(ageSec) && ageSec >= 0 ? ageSec * 1000 : null
}

export async function isRelayInstallLockStale(
  conn: RemoteInstallTransport,
  lockDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST
): Promise<boolean> {
  const ageMs = await readInstallLockAgeMs(conn, lockDir, host)
  return ageMs !== null && ageMs > INSTALL_LOCK_STALE_MS
}

/** A held lock's wait; `takeoverInMs` is null when no takeover is due before this attempt gives up.
 * `holderGone`: a flock-backed lock whose holder exited, taken over within seconds. */
export type InstallLockWait = {
  takeoverInMs: number | null
  givesUpInMs: number
  holderGone?: boolean
}

/** Exclusive host-native creation preserves lock markers older Windows clients recognize. */
export async function acquireInstallLock(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  options?: {
    signal?: AbortSignal
    lockName?: string
    /** False for a lock whose directory is not a relay version dir, so no GC claim can name it. */
    relayGcClaim?: boolean
    /** False when a held lock is a fence whose age cannot prove its owner's work is finished. */
    allowStaleTakeover?: boolean
    waitTimeoutMs?: number
    /** Atomic owner writes let holders prove continued ownership. */
    owner?: InstallLockOwnerFile
    /** Take a lock that already holds our token, until INSTALL_LOCK_STALE_MS: past it, a create
     * frozen before its owner write could have put our token on a successor's lock. */
    acceptOwn?: boolean
    /** Proven-exited owner token permits early takeover. */
    exitedOwner?: InstallLockExitedOwnerProof
    /** Keep waiting until the held lock turns stale rather than timing out just before takeover. */
    waitThroughStaleTakeover?: boolean
    /** Reported at each stale recheck while another holder keeps the lock. */
    onWait?: (wait: InstallLockWait) => void
    /** POSIX: take over a flock-backed lock whose holder and fenced commands are all gone. */
    probeExitedHolder?: boolean
    /** When `waitTimeoutMs === 0`, wait once (~6 s) to confirm a holder the first probe saw gone. */
    waitToConfirmExitedHolder?: boolean
  }
): Promise<void> {
  const lockDir = joinRemotePath(host, remoteRelayDir, options?.lockName ?? RELAY_INSTALL_LOCK_NAME)
  const waitTimeoutMs = options?.waitTimeoutMs ?? INSTALL_LOCK_TIMEOUT_MS
  if (!Number.isSafeInteger(waitTimeoutMs) || waitTimeoutMs < 0) {
    throw new Error('Install lock wait timeout must be a non-negative integer.')
  }
  const relayGcClaim = options?.relayGcClaim ?? true
  const isClaimed = (): Promise<boolean> =>
    relayGcClaim
      ? isRelayGcClaimed(conn, remoteRelayDir, host, options?.signal)
      : Promise.resolve(false)
  // GC can claim between our probe and lock acquisition; recheck under the lock so one side backs off.
  // The last pass lost its lock to a cleanup claim, so a deadline now must not read as reusable.
  let lostToGcClaim = false
  const keptAfterGcRecheck = async (): Promise<boolean> => {
    if (!(await unlessUnconfirmed(isClaimed(), true)) && !options?.signal?.aborted) {
      return true
    }
    lostToGcClaim = true
    const release = options?.owner
      ? removeOwnedInstallLockCommand(host, lockDir, options.owner)
      : removeRemoteTreeCommand(host, lockDir)
    await unlessUnconfirmed(execHostCommand(conn, host, release), '')
    options?.signal?.throwIfAborted()
    return false
  }

  const start = Date.now()
  let deadline = start + waitTimeoutMs
  // Busy means a holder answered; a lock command that only ever failed reports its own error.
  let sawHolder = false
  let lastCommandError: unknown
  let lastStaleCheckAt = Number.NEGATIVE_INFINITY
  let lastAbandonedRevision = options?.exitedOwner?.abandonedRevision?.() ?? 0
  let lastWaitLogAt = Number.NEGATIVE_INFINITY
  let lastHolderProbeAt = Number.NEGATIVE_INFINITY
  let extendedForHolderConfirm = false
  const holderTakeover: HolderTakeoverState = { gone: null }
  const probedOwner =
    options?.probeExitedHolder && !isWindowsRemoteHost(host) ? options.owner : undefined
  let reportedHolderGone = false
  // Age as last read, so a probe-driven report can still count down to the stale takeover.
  let lastAge: { ms: number; at: number } | null = null
  // A holder read gone means takeover in seconds, not at the lock's stale age.
  const reportWait = (): void => {
    reportedHolderGone = holderTakeover.gone !== null
    const ageMs = lastAge === null ? null : lastAge.ms + (Date.now() - lastAge.at)
    const takeoverInMs = reportedHolderGone
      ? INSTALL_LOCK_HOLDER_PROBE_MS
      : ageMs === null
        ? null
        : Math.max(0, INSTALL_LOCK_STALE_MS - ageMs)
    // Capped so a holder that keeps refreshing the lock cannot extend the wait forever.
    const cap = start + INSTALL_LOCK_STALE_MS + 2 * INSTALL_LOCK_STALE_RECHECK_MS
    if (options?.waitThroughStaleTakeover && takeoverInMs !== null) {
      // Lock age, not this attempt, sets the takeover time; a relaunch waits only the rest.
      deadline = Math.max(
        deadline,
        Math.min(Date.now() + takeoverInMs + INSTALL_LOCK_STALE_RECHECK_MS, cap)
      )
    }
    const now = Date.now()
    // Promise a takeover only if this attempt is still waiting when it comes due.
    options?.onWait?.({
      takeoverInMs: takeoverInMs !== null && now + takeoverInMs < deadline ? takeoverInMs : null,
      givesUpInMs: Math.max(0, deadline - now),
      ...(reportedHolderGone ? { holderGone: true } : {})
    })
  }
  while (true) {
    // Recover crashed GC claims rather than polling them forever.
    if (relayGcClaim) {
      // Not bounded by this attempt's deadline: a held claim marks this slot being deleted, so
      // even a zero-wait caller must not reuse it meanwhile. The claim wait has its own bound.
      await waitForRelayGcClaimRelease(conn, remoteRelayDir, host, options?.signal, {
        busyError: () => installLockBusyError(lockDir, Date.now() - start, true),
        // A held claim can stall a once-instant reuse for minutes: report it like a busy lock.
        onClaimed: (givesUpInMs) => options?.onWait?.({ takeoverInMs: null, givesUpInMs })
      })
    }
    lostToGcClaim = false
    options?.signal?.throwIfAborted()
    await execHostCommand(conn, host, acquireInstallLockParentCommand(host, remoteRelayDir), {
      signal: options?.signal
    })
    try {
      const createCommand = tryCreateInstallLockCommand(
        host,
        lockDir,
        options?.owner,
        options?.acceptOwn && Date.now() - start < INSTALL_LOCK_STALE_MS
      )
      const result = await execHostCommand(conn, host, createCommand, {
        signal: options?.signal
      })
      if (result.trim().endsWith('OK') && (await keptAfterGcRecheck())) {
        return
      }
      sawHolder = true
    } catch (err) {
      if (
        isUnconfirmedSshCommandTermination(err) ||
        isLocalInstallGateError(err) ||
        (isSshCommandExitError(err) && err.exitCode === INSTALL_LOCK_UNWRITABLE_EXIT_CODE)
      ) {
        throw err
      }
      options?.signal?.throwIfAborted()
      // Retried until the bounded wait expires: one refused channel is not a verdict.
      lastCommandError = err
    }
    if (probedOwner && Date.now() - lastHolderProbeAt >= INSTALL_LOCK_HOLDER_PROBE_MS) {
      lastHolderProbeAt = Date.now()
      const steal = await tryTakeOverExitedHolder(
        conn,
        host,
        lockDir,
        probedOwner,
        holderTakeover,
        INSTALL_LOCK_STALE_SECONDS,
        options?.signal
      )
      if (steal) {
        console.warn(`[ssh] Stealing ${stealReason(steal.trim())} install lock at ${lockDir}`)
        if (await keptAfterGcRecheck()) {
          return
        }
      }
      if (
        !extendedForHolderConfirm &&
        options?.waitToConfirmExitedHolder &&
        waitTimeoutMs === 0 &&
        holderTakeover.gone !== null
      ) {
        extendedForHolderConfirm = true
        deadline = Math.max(deadline, Date.now() + INSTALL_LOCK_HOLDER_CONFIRM_WAIT_MS)
      }
      // After the first age report, every probe that flips the holder's state is reported at once.
      if (
        (holderTakeover.gone !== null) !== reportedHolderGone &&
        Number.isFinite(lastStaleCheckAt) &&
        (options?.onWait || options?.waitThroughStaleTakeover)
      ) {
        reportWait()
      }
    }
    const currentAbandonedRevision = options?.exitedOwner?.abandonedRevision?.() ?? 0
    if (
      options?.allowStaleTakeover !== false &&
      (currentAbandonedRevision !== lastAbandonedRevision ||
        Date.now() - lastStaleCheckAt >= INSTALL_LOCK_STALE_RECHECK_MS)
    ) {
      lastStaleCheckAt = Date.now()
      lastAbandonedRevision = currentAbandonedRevision
      const exitedOwner = await exitedOwnerFor(lockDir, options)
      // Recover stale locks immediately, then recheck as fresh locks age.
      const steal = await unlessUnconfirmed(
        stealInstallLock(conn, host, lockDir, INSTALL_LOCK_STALE_SECONDS, {
          owner: options?.owner,
          exitedOwner,
          signal: options?.signal
        }),
        'BUSY'
      )
      options?.signal?.throwIfAborted()
      if (steal.trim().endsWith('OK')) {
        const reason = stealReason(steal.trim())
        if (exitedOwner && reason === 'exited-owner') {
          options?.exitedOwner?.reclaimed(exitedOwner.token)
        }
        console.warn(`[ssh] Stealing ${reason} install lock at ${lockDir}`)
        if (await keptAfterGcRecheck()) {
          return
        }
      } else if (options?.onWait || options?.waitThroughStaleTakeover) {
        const ageMs = await readInstallLockAgeMs(conn, lockDir, host, options.signal)
        lastAge = ageMs === null ? null : { ms: ageMs, at: Date.now() }
        reportWait()
      }
    }
    if (Date.now() - lastWaitLogAt >= INSTALL_LOCK_STALE_RECHECK_MS) {
      lastWaitLogAt = Date.now()
      console.info(`[ssh] Waiting for install lock at ${lockDir}`)
    }
    if (Date.now() >= deadline) {
      if (!sawHolder && lastCommandError !== undefined) {
        throw lastCommandError
      }
      throw installLockBusyError(lockDir, deadline - start, lostToGcClaim)
    }
    await waitForInstallLockPoll(options?.signal)
  }
}

function stealReason(result: string): string {
  if (result.endsWith('REBOOT_OK')) {
    return 'previous-boot'
  }
  if (result.endsWith('EXITED_OWNER_OK')) {
    return 'exited-owner'
  }
  return result.endsWith('HOLDER_EXITED_OK') ? 'exited-holder' : 'stale'
}

export type InstallLockExitedOwnerProof = {
  /** The token (and optional quiet-seconds override) a provably exited or abandoned holder wrote into `lockDir`. */
  find(lockDir: string): Promise<string | { token: string; quietSeconds?: number } | null>
  reclaimed(token: string): void
  quietSeconds: number
  /** Held by the steal across the takeover, so no mutation is admitted under the old owner. */
  mutationLock?: string
  /** Monotonic counter bumped when an in-process sibling abandons an install lock. */
  abandonedRevision?: () => number
}

async function exitedOwnerFor(
  lockDir: string,
  options: { owner?: InstallLockOwnerFile; exitedOwner?: InstallLockExitedOwnerProof } | undefined
): Promise<InstallLockExitedOwner | undefined> {
  const proof = options?.exitedOwner
  const found = proof && options?.owner ? await proof.find(lockDir) : null
  if (!proof || !options?.owner || found === null) {
    return undefined
  }
  const match = typeof found === 'string' ? { token: found } : found
  return {
    fileName: options.owner.fileName,
    token: match.token,
    quietSeconds: match.quietSeconds ?? proof.quietSeconds,
    mutationLock: proof.mutationLock
  }
}

function waitForInstallLockPoll(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const handleAbort = (): void => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', handleAbort)
      reject(signal?.reason)
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort)
      resolve()
    }, INSTALL_LOCK_POLL_MS)
    signal?.addEventListener('abort', handleAbort, { once: true })
    if (signal?.aborted) {
      handleAbort()
    }
  })
}
