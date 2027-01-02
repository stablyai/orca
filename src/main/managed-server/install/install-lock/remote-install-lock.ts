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

type AcquireInstallLockOptions = {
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

/** One acquireInstallLock call: what it was asked, then what its passes have seen so far. */
type InstallLockAttempt = {
  readonly conn: RemoteInstallTransport
  readonly remoteRelayDir: string
  readonly host: RemoteHostPlatform
  readonly options: AcquireInstallLockOptions
  readonly lockDir: string
  readonly relayGcClaim: boolean
  /** Our owner file when this attempt may probe for a holder that exited. */
  readonly probedOwner: InstallLockOwnerFile | undefined
  readonly startedAt: number
  deadline: number
  /** Busy means a holder answered; a lock command that only ever failed reports its own error. */
  sawHolder: boolean
  lastCommandError: unknown
  /** The last pass lost its lock to a cleanup claim, so a deadline now must not read as reusable. */
  lostToGcClaim: boolean
  lastStaleCheckAt: number
  lastAbandonedRevision: number
  lastWaitLogAt: number
  lastHolderProbeAt: number
  extendedForHolderConfirm: boolean
  readonly holderTakeover: HolderTakeoverState
  reportedHolderGone: boolean
  /** Age as last read, so a probe-driven report can still count down to the stale takeover. */
  lastAge: { ms: number; at: number } | null
}

/** Exclusive host-native creation preserves lock markers older Windows clients recognize. */
export async function acquireInstallLock(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  options: AcquireInstallLockOptions = {}
): Promise<void> {
  const attempt = startInstallLockAttempt(conn, remoteRelayDir, host, options)
  while (true) {
    await waitOutGcClaim(attempt)
    options.signal?.throwIfAborted()
    await execHostCommand(conn, host, acquireInstallLockParentCommand(host, remoteRelayDir), {
      signal: options.signal
    })
    if (
      (await tryCreateLock(attempt)) ||
      (await tryTakeOverGoneHolder(attempt)) ||
      (await tryTakeOverStaleLock(attempt))
    ) {
      return
    }
    logStillWaiting(attempt)
    throwIfOutOfTime(attempt)
    await waitForInstallLockPoll(options.signal)
  }
}

function startInstallLockAttempt(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform,
  options: AcquireInstallLockOptions
): InstallLockAttempt {
  const waitTimeoutMs = options.waitTimeoutMs ?? INSTALL_LOCK_TIMEOUT_MS
  if (!Number.isSafeInteger(waitTimeoutMs) || waitTimeoutMs < 0) {
    throw new Error('Install lock wait timeout must be a non-negative integer.')
  }
  const startedAt = Date.now()
  return {
    conn,
    remoteRelayDir,
    host,
    options,
    lockDir: joinRemotePath(host, remoteRelayDir, options.lockName ?? RELAY_INSTALL_LOCK_NAME),
    relayGcClaim: options.relayGcClaim ?? true,
    probedOwner:
      options.probeExitedHolder && !isWindowsRemoteHost(host) ? options.owner : undefined,
    startedAt,
    deadline: startedAt + waitTimeoutMs,
    sawHolder: false,
    lastCommandError: undefined,
    lostToGcClaim: false,
    lastStaleCheckAt: Number.NEGATIVE_INFINITY,
    lastAbandonedRevision: options.exitedOwner?.abandonedRevision?.() ?? 0,
    lastWaitLogAt: Number.NEGATIVE_INFINITY,
    lastHolderProbeAt: Number.NEGATIVE_INFINITY,
    extendedForHolderConfirm: false,
    holderTakeover: { gone: null },
    reportedHolderGone: false,
    lastAge: null
  }
}

/** Recovers crashed GC claims rather than polling them forever. */
async function waitOutGcClaim(attempt: InstallLockAttempt): Promise<void> {
  const { conn, remoteRelayDir, host, lockDir, options } = attempt
  if (attempt.relayGcClaim) {
    // Not bounded by this attempt's deadline: a held claim marks this slot being deleted, so
    // even a zero-wait caller must not reuse it meanwhile. The claim wait has its own bound.
    await waitForRelayGcClaimRelease(conn, remoteRelayDir, host, options.signal, {
      busyError: () => installLockBusyError(lockDir, Date.now() - attempt.startedAt, true),
      // A held claim can stall a once-instant reuse for minutes: report it like a busy lock.
      onClaimed: (givesUpInMs) => options.onWait?.({ takeoverInMs: null, givesUpInMs })
    })
  }
  attempt.lostToGcClaim = false
}

/** True once the lock is ours. */
async function tryCreateLock(attempt: InstallLockAttempt): Promise<boolean> {
  const { conn, host, lockDir, options } = attempt
  try {
    const createCommand = tryCreateInstallLockCommand(
      host,
      lockDir,
      options.owner,
      options.acceptOwn && Date.now() - attempt.startedAt < INSTALL_LOCK_STALE_MS
    )
    const result = await execHostCommand(conn, host, createCommand, { signal: options.signal })
    if (result.trim().endsWith('OK') && (await keptAfterGcRecheck(attempt))) {
      return true
    }
    attempt.sawHolder = true
  } catch (err) {
    if (
      isUnconfirmedSshCommandTermination(err) ||
      isLocalInstallGateError(err) ||
      (isSshCommandExitError(err) && err.exitCode === INSTALL_LOCK_UNWRITABLE_EXIT_CODE)
    ) {
      throw err
    }
    options.signal?.throwIfAborted()
    // Retried until the bounded wait expires: one refused channel is not a verdict.
    attempt.lastCommandError = err
  }
  return false
}

/** Takes over a flock-backed lock whose holder exited; true once the lock is ours. */
async function tryTakeOverGoneHolder(attempt: InstallLockAttempt): Promise<boolean> {
  const { conn, host, lockDir, options, probedOwner, holderTakeover } = attempt
  if (!probedOwner || Date.now() - attempt.lastHolderProbeAt < INSTALL_LOCK_HOLDER_PROBE_MS) {
    return false
  }
  attempt.lastHolderProbeAt = Date.now()
  const steal = await tryTakeOverExitedHolder(
    conn,
    host,
    lockDir,
    probedOwner,
    holderTakeover,
    INSTALL_LOCK_STALE_SECONDS,
    options.signal
  )
  if (steal && (await keptAfterSteal(attempt, stealReason(steal.trim())))) {
    return true
  }
  if (
    !attempt.extendedForHolderConfirm &&
    options.waitToConfirmExitedHolder &&
    options.waitTimeoutMs === 0 &&
    holderTakeover.gone !== null
  ) {
    attempt.extendedForHolderConfirm = true
    attempt.deadline = Math.max(attempt.deadline, Date.now() + INSTALL_LOCK_HOLDER_CONFIRM_WAIT_MS)
  }
  // After the first age report, every probe that flips the holder's state is reported at once.
  if (
    (holderTakeover.gone !== null) !== attempt.reportedHolderGone &&
    Number.isFinite(attempt.lastStaleCheckAt) &&
    needsWaitReport(options)
  ) {
    reportWait(attempt)
  }
  return false
}

/** Takes over a lock that is too old or whose owner provably exited; true once the lock is ours. */
async function tryTakeOverStaleLock(attempt: InstallLockAttempt): Promise<boolean> {
  const { conn, host, lockDir, options } = attempt
  const abandonedRevision = options.exitedOwner?.abandonedRevision?.() ?? 0
  // Recover stale locks immediately, then recheck as fresh locks age.
  const due =
    abandonedRevision !== attempt.lastAbandonedRevision ||
    Date.now() - attempt.lastStaleCheckAt >= INSTALL_LOCK_STALE_RECHECK_MS
  if (options.allowStaleTakeover === false || !due) {
    return false
  }
  attempt.lastStaleCheckAt = Date.now()
  attempt.lastAbandonedRevision = abandonedRevision
  const exitedOwner = await exitedOwnerFor(lockDir, options)
  const steal = await unlessUnconfirmed(
    stealInstallLock(conn, host, lockDir, INSTALL_LOCK_STALE_SECONDS, {
      owner: options.owner,
      exitedOwner,
      signal: options.signal
    }),
    'BUSY'
  )
  options.signal?.throwIfAborted()
  if (steal.trim().endsWith('OK')) {
    const reason = stealReason(steal.trim())
    if (exitedOwner && reason === 'exited-owner') {
      options.exitedOwner?.reclaimed(exitedOwner.token)
    }
    return keptAfterSteal(attempt, reason)
  }
  if (needsWaitReport(options)) {
    const ageMs = await readInstallLockAgeMs(conn, lockDir, host, options.signal)
    attempt.lastAge = ageMs === null ? null : { ms: ageMs, at: Date.now() }
    reportWait(attempt)
  }
  return false
}

function keptAfterSteal(attempt: InstallLockAttempt, reason: string): Promise<boolean> {
  console.warn(`[ssh] Stealing ${reason} install lock at ${attempt.lockDir}`)
  return keptAfterGcRecheck(attempt)
}

/** GC can claim between our probe and lock acquisition; recheck under the lock so one side backs off. */
async function keptAfterGcRecheck(attempt: InstallLockAttempt): Promise<boolean> {
  const { conn, remoteRelayDir, host, lockDir, options } = attempt
  const claimed =
    attempt.relayGcClaim &&
    (await unlessUnconfirmed(isRelayGcClaimed(conn, remoteRelayDir, host, options.signal), true))
  if (!claimed && !options.signal?.aborted) {
    return true
  }
  attempt.lostToGcClaim = true
  const release = options.owner
    ? removeOwnedInstallLockCommand(host, lockDir, options.owner)
    : removeRemoteTreeCommand(host, lockDir)
  await unlessUnconfirmed(execHostCommand(conn, host, release), '')
  options.signal?.throwIfAborted()
  return false
}

/** Waiting through a stale takeover needs the report too: it is what moves the deadline. */
function needsWaitReport(options: AcquireInstallLockOptions): boolean {
  return Boolean(options.onWait || options.waitThroughStaleTakeover)
}

/** Tells the caller how long the wait may last, and first extends the deadline where asked to. */
function reportWait(attempt: InstallLockAttempt): void {
  const { options } = attempt
  attempt.reportedHolderGone = attempt.holderTakeover.gone !== null
  const takeoverInMs = msUntilTakeover(attempt)
  // Capped so a holder that keeps refreshing the lock cannot extend the wait forever.
  const cap = attempt.startedAt + INSTALL_LOCK_STALE_MS + 2 * INSTALL_LOCK_STALE_RECHECK_MS
  if (options.waitThroughStaleTakeover && takeoverInMs !== null) {
    // Lock age, not this attempt, sets the takeover time; a relaunch waits only the rest.
    attempt.deadline = Math.max(
      attempt.deadline,
      Math.min(Date.now() + takeoverInMs + INSTALL_LOCK_STALE_RECHECK_MS, cap)
    )
  }
  const now = Date.now()
  // Promise a takeover only if this attempt is still waiting when it comes due.
  options.onWait?.({
    takeoverInMs:
      takeoverInMs !== null && now + takeoverInMs < attempt.deadline ? takeoverInMs : null,
    givesUpInMs: Math.max(0, attempt.deadline - now),
    ...(attempt.reportedHolderGone ? { holderGone: true } : {})
  })
}

/** Null when the lock's age is unknown. */
function msUntilTakeover({ holderTakeover, lastAge }: InstallLockAttempt): number | null {
  // A holder read gone means takeover in seconds, not at the lock's stale age.
  if (holderTakeover.gone !== null) {
    return INSTALL_LOCK_HOLDER_PROBE_MS
  }
  return lastAge === null
    ? null
    : Math.max(0, INSTALL_LOCK_STALE_MS - (lastAge.ms + (Date.now() - lastAge.at)))
}

function logStillWaiting(attempt: InstallLockAttempt): void {
  if (Date.now() - attempt.lastWaitLogAt >= INSTALL_LOCK_STALE_RECHECK_MS) {
    attempt.lastWaitLogAt = Date.now()
    console.info(`[ssh] Waiting for install lock at ${attempt.lockDir}`)
  }
}

function throwIfOutOfTime(attempt: InstallLockAttempt): void {
  if (Date.now() < attempt.deadline) {
    return
  }
  if (!attempt.sawHolder && attempt.lastCommandError !== undefined) {
    throw attempt.lastCommandError
  }
  throw installLockBusyError(
    attempt.lockDir,
    attempt.deadline - attempt.startedAt,
    attempt.lostToGcClaim
  )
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
  options: AcquireInstallLockOptions
): Promise<InstallLockExitedOwner | undefined> {
  const proof = options.exitedOwner
  const found = proof && options.owner ? await proof.find(lockDir) : null
  if (!proof || !options.owner || found === null) {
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
