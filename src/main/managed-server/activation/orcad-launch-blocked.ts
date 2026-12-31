// A launch the slot guard refused spawned nothing and changed nothing; name which check refused.
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { noteQuotedError } from './orcad-quoted-error'
import { quotePosixShellUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import { ORCAD_LAUNCH_BLOCKED_FOLDER_KEY } from '../install/orcad-loopback-owner-gone-script'
import {
  ORCAD_LAUNCH_BLOCKED_MARKER,
  ORCAD_LAUNCH_BLOCKED_REASON_KEY,
  ORCAD_LAUNCH_SPAWNED_MARKER
} from '../install/orcad-remote-pid-marker'

export const ORCAD_RECOVERY_LAUNCH_BLOCKED_CODE = 'orcad_recovery_launch_blocked'

/** The guard's reason code when a launch refused before spawning; null for any other failure. */
export function orcadLaunchBlockedReason(error: unknown): string | null {
  if (error instanceof OrcadLaunchBlockedError) {
    return error.reason
  }
  if (!isSshCommandExitError(error)) {
    return null
  }
  const lines = error.stdout.split(/\r?\n/u).map((line) => line.trim())
  if (!lines.includes(ORCAD_LAUNCH_BLOCKED_MARKER) || lines.includes(ORCAD_LAUNCH_SPAWNED_MARKER)) {
    return null
  }
  const prefix = `${ORCAD_LAUNCH_BLOCKED_REASON_KEY}=`
  const reason = lines.find((line) => line.startsWith(prefix))?.slice(prefix.length) ?? ''
  // The probe's answer is echoed as-is; keep the quoted reason to one short token.
  return reason.replace(/[^A-Za-z0-9_:=.-]/gu, '_').slice(0, 120) || 'unspecified'
}

/** What helps where a restart proves nothing. Empty on macOS, and when a server may have answered. */
export function leftoverFilesAdvice(reason: string, cause: unknown, os?: string): string {
  if (os === 'darwin' || !/^[FU]:(CLEAN|REFUSED|MISSING_SOCK|BAD_META)(:|$)/u.test(reason)) {
    return ''
  }
  const guard = cause instanceof OrcadLaunchBlockedError ? cause.cause : cause
  const line = new RegExp(`^${ORCAD_LAUNCH_BLOCKED_FOLDER_KEY}=(/.*)$`, 'gmu')
  const [data, slot] = [...(isSshCommandExitError(guard) ? guard.stdout : '').matchAll(line)]
  const files = [
    ...['orcad.lock', 'orca-runtime.json'].map((name) => `${data?.[1]}/${name}`),
    ...['readiness', 'pid', 'pid-boot', 'pid-machine'].map((name) => `${slot?.[1]}/.orcad-${name}`)
  ]
  return !data || !slot
    ? ' If a restart does not help, connect again in 5 minutes; if the lock is still unused, this message then says how to clear it.'
    : ' If a restart does not help, Orca cannot tell whether another computer or container still uses this home folder, for example on a network drive. ' +
        'Check all of them, also paused ones. Only if none runs Orca on this folder, run this on the host and connect again: ' +
        `rm -f ${files.map(quotePosixShellUnlessPlain).join(' ')}`
}

// Guard codes (orcad-remote-pid-marker.ts); F: and U: carry the data-root probe's answer.
const CHECKS: Record<string, string> = {
  M1: 'another start of this server held its launch lock (flock)',
  M2: 'another start of this server held its launch lock',
  M3: 'the launch lock was taken over before the server started',
  P1: 'a process named in the server PID file could not be identified',
  P2: 'another user’s process is named in the server PID file',
  S1: 'the running processes could not all be checked for this server version',
  S2: 'an Orca server for this version runs as another user (started with sudo or su?)',
  U1: 'the server readiness file belongs to another data folder',
  U2: 'the server readiness file is too large to check'
}

/**
 * Another launch, a probe that timed out, a process mid-exit or a scan that raced process churn
 * can clear on its own; wake paths reprobe on the retried code, so a retry is the right answer.
 * A probe answer counts only where the guard has a branch that can still pass with it
 * (orcad-remote-pid-marker.ts, orcad-relaunch-probe-verdict.ts); any other stays lasting.
 */
export function orcadLaunchBlockClearsItself(reason: string, os = 'linux'): boolean {
  if (/^M[1-3]$/u.test(reason) || reason === 'P1' || reason === 'S1') {
    return true
  }
  const [prefix, probe, flags] = reason.split(':')
  if (prefix === 'U') {
    // The next probe may answer CLEAN. BAD_META passes by itself only on its local-lock branch
    // (once orcad.lock is over 30 s old with a dead holder); its other branches wait on a reboot.
    return probe === 'UNKNOWN' || probe === 'BUSY' || (probe === 'BAD_META' && flags === 'LOCK')
  }
  if (prefix !== 'F') {
    return false
  }
  // F flags are <local fs><data root owned>. Unowned, no later answer passes; a busy or timed-out
  // probe can answer CLEAN next. BAD_META passes on Linux only, local and owned, with a lock that
  // names its PID namespace and is over 30 s old with a dead holder (the code can't show the
  // namespace, so a lock without one refuses until a reboot; a live holder refuses until it exits).
  // macOS has no BAD_META pass at all. Both residuals are bounded by the 35 s floor.
  return (
    ((probe === 'UNKNOWN' || probe === 'BUSY') && flags?.[1] === '1') ||
    (probe === 'BAD_META' && flags === '11' && os !== 'darwin')
  )
}

/** The refusing check in a few words, for messages that frame the refusal themselves. */
export function describeOrcadLaunchCheck(reason: string): string {
  const probe = /^([FU]):([A-Z_]*)/u.exec(reason)
  if (!probe) {
    return CHECKS[reason] ?? 'a launch check failed'
  }
  const which = probe[1] === 'F' ? 'an earlier server instance' : 'this server version'
  return probe[2] === 'BUSY'
    ? `another Orca server still answers on the server data folder (${which})`
    : `Orca could not prove that no earlier server still owns the server data folder (${which}, probe ${probe[2]})`
}

/** Self-clearing refusals on one host, since its last settled launch or recovery, before they are surfaced as lasting. */
export const ORCAD_LAUNCH_BLOCK_RETRY_LIMIT = 3
/**
 * ...and how long they must have kept refusing since the first: past the guard's 30 s old-lock
 * pass (BAD_META), so a reconnect ladder gives a self-clearing check about as long as before.
 */
export const ORCAD_LAUNCH_BLOCK_RETRY_FLOOR_MS = 35_000
/**
 * A quiet gap longer than this since a host's last refusal starts a new streak (say, after the
 * advised wsl --shutdown, or a sleep the monotonic clock ran on through). The WSL reconnect
 * ladder's longest pause is 30 s plus up to 20% jitter (36 s), and the next deploy runs before
 * its launch refuses, so twice the floor keeps one ladder in one streak.
 */
export const ORCAD_LAUNCH_BLOCK_STREAK_LAPSE_MS = 2 * ORCAD_LAUNCH_BLOCK_RETRY_FLOOR_MS

const RESTART_WSL =
  'for WSL, run wsl --shutdown, which also stops every other distro and Docker Desktop'

const streaks = new Map<string, { count: number; firstAt: number; lastAt: number }>()
// Monotonic, so a wall-clock jump can neither end a streak early nor stretch it.
let streakClock = (): number => performance.now()

/** One streak per host and activation root, shared by every launch and recovery there. */
export function orcadLaunchBlockStreakKey(
  conn: { getTarget?: () => { id: string } | { id: string; kind: string } },
  activationRoot: string
): string {
  try {
    const target = conn.getTarget?.()
    if (target) {
      return `${'kind' in target ? target.kind : 'ssh'}:${target.id}\0${activationRoot}`
    }
  } catch {
    // A host that can't name itself still gets a bounded streak, keyed by its activation root.
  }
  return `unnamed\0${activationRoot}`
}

/**
 * Counts this refusal on `hostKey` and says whether it should still be retried silently: a
 * self-clearing code is, until ORCAD_LAUNCH_BLOCK_RETRY_LIMIT of them (any mix, such as M1 then
 * M2) have refused since the host's last settled start AND the first of them is at least
 * ORCAD_LAUNCH_BLOCK_RETRY_FLOOR_MS old.
 */
export function retryOrcadLaunchBlock(hostKey: string, reason: string, os?: string): boolean {
  if (!orcadLaunchBlockClearsItself(reason, os)) {
    return false
  }
  const now = streakClock()
  const prior = (() => {
    const last = streaks.get(hostKey)
    return last && now - last.lastAt <= ORCAD_LAUNCH_BLOCK_STREAK_LAPSE_MS ? last : undefined
  })()
  const streak = { count: (prior?.count ?? 0) + 1, firstAt: prior?.firstAt ?? now, lastAt: now }
  streaks.set(hostKey, streak)
  return (
    streak.count < ORCAD_LAUNCH_BLOCK_RETRY_LIMIT ||
    now - streak.firstAt < ORCAD_LAUNCH_BLOCK_RETRY_FLOOR_MS
  )
}

/** Only a settled start ends that host's streak: a ready launch, or a recovery that relaunched and finished. */
export function endOrcadLaunchBlockStreak(hostKey: string): void {
  streaks.delete(hostKey)
}

/**
 * A server proven live on this host (already running, adopted, or woken) is a settled start too:
 * a connect that launches nothing must not leave an old count behind for a later refusal.
 */
export function endOrcadLaunchBlockStreaksOn(
  conn: Parameters<typeof orcadLaunchBlockStreakKey>[0]
): void {
  const prefix = orcadLaunchBlockStreakKey(conn, '')
  // An unnamed host's streaks are keyed only by activation root; leave them to its own launches.
  if (prefix.startsWith('unnamed\0')) {
    return
  }
  for (const key of streaks.keys()) {
    if (key.startsWith(prefix)) {
      streaks.delete(key)
    }
  }
}

/** A recovery refusal as the error to throw: the slot guard's typed refusal keeps its retry verdict. */
export function orcadRecoveryRefusalError(refusal: {
  reason: string
  launchBlocked?: OrcadLaunchBlockedError
  quotedError?: Error
}): Error {
  return refusal.launchBlocked ?? noteQuotedError(new Error(refusal.reason), refusal.quotedError)
}

/** Where the refused launch ran: inside an interrupted activation's recovery, or any other start. */
export type OrcadLaunchBlockedContext = 'recovery' | 'launch'

export function describeOrcadLaunchBlocked(
  reason: string,
  retried = true,
  context: OrcadLaunchBlockedContext = 'recovery',
  os?: string
): string {
  const transient = orcadLaunchBlockClearsItself(reason, os)
  const since = context === 'recovery' ? 'a recovery' : 'a successful start'
  const repeated = transient
    ? `Launch checks that usually clear by themselves kept refusing for over ${ORCAD_LAUNCH_BLOCK_RETRY_FLOOR_MS / 1000} seconds (${ORCAD_LAUNCH_BLOCK_RETRY_LIMIT} times or more) without ${since} in between, so this is not clearing by itself. `
    : ''
  const then =
    context === 'recovery'
      ? 'then connect again; Orca then finishes the interrupted activation.'
      : 'then connect again.'
  const advice =
    transient && retried
      ? `This usually clears by itself; connect again in a moment. If it keeps happening, restart the host (${RESTART_WSL}).`
      : // wsl --terminate keeps the WSL VM and its boot, so the same check refuses again; --shutdown restarts it.
        `${repeated}Stop any orcad process left running on the host, or restart the host (${RESTART_WSL}), ${then}`
  const lead =
    context === 'recovery'
      ? 'The interrupted activation could not be finished: the server did not start because'
      : 'Orca’s server did not start because'
  return `${lead} ${describeOrcadLaunchCheck(reason)} (launch check ${reason}). Nothing was started or changed. ${advice}`
}

/**
 * A launch the slot guard refused before spawning, with readable text in place of the command.
 * `retry` is false for a lasting check, or a self-clearing one that has repeated past the limit:
 * retry ladders stop on it and surface the message.
 */
export class OrcadLaunchBlockedError extends Error {
  constructor(
    readonly reason: string,
    readonly retry: boolean,
    options?: { cause?: unknown; context?: OrcadLaunchBlockedContext; os?: string }
  ) {
    super(
      describeOrcadLaunchBlocked(reason, retry, options?.context ?? 'launch', options?.os) +
        (retry ? '' : leftoverFilesAdvice(reason, options?.cause, options?.os)),
      options
    )
    this.name = 'OrcadLaunchBlockedError'
  }
}

/** One launch's view of its host's refusal streak: a refusal is typed and counted, a ready start ends the run. */
export function orcadLaunchBlockTracker(
  conn: Parameters<typeof orcadLaunchBlockStreakKey>[0],
  activationRoot: string,
  os?: string
): { refusal: (error: unknown) => unknown; settle: (state: string) => void } {
  const key = orcadLaunchBlockStreakKey(conn, activationRoot)
  return {
    // A guard refusal reads as its check, never as the command dump, on every launch path.
    refusal: (error) => toOrcadLaunchBlockedError(error, key, os) ?? error,
    settle: (state) => {
      if (state === 'ready') {
        endOrcadLaunchBlockStreak(key)
      }
    }
  }
}

/** The guard's typed refusal behind `error`, also when a wrapper (an update's deferral) carries it as `cause`. */
export function orcadLaunchBlockedCause(error: unknown): OrcadLaunchBlockedError | null {
  for (let current = error, depth = 0; current instanceof Error && depth < 8; depth += 1) {
    if (current instanceof OrcadLaunchBlockedError) {
      return current
    }
    current = current.cause
  }
  return null
}

/** Counts a refused launch on its host's streak; null when `error` is no guard refusal. */
export function toOrcadLaunchBlockedError(
  error: unknown,
  hostKey: string,
  os?: string
): OrcadLaunchBlockedError | null {
  const reason = orcadLaunchBlockedReason(error)
  if (reason === null) {
    return null
  }
  return error instanceof OrcadLaunchBlockedError
    ? error
    : new OrcadLaunchBlockedError(reason, retryOrcadLaunchBlock(hostKey, reason, os), {
        cause: error,
        os
      })
}
