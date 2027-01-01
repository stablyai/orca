import { EXIT_SETTLE_MS } from './wsl-orcad-liveness-evidence'
import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { SystemPowerLifecycleListener } from '../../../power/system-power-lifecycle'
import type { WslRunningDistrosRead } from '../../discovery/wsl-background-distro-gate'
import type { WslGuestIdentity } from '../../execution/wsl-guest-process-identity'
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import type { WslOrcadConnectionManager } from '../connection/wsl-orcad-connection'
import type { WslOrcadConnectionStatus } from '../connection/wsl-orcad-connection-status'
import type { WslLivenessEvidence, WslLivenessTrigger } from './wsl-orcad-liveness-verdict'
import { defaultWslOrcadEnvironmentId } from '../wsl-orcad-environment-id'
import { getManagedOrcadCrashLoopBrake } from '../../../managed-server/lifecycle/orcad-managed-crash-loop'
import { WslOrcadReconnectBackoff } from '../connection/wsl-orcad-reconnect-backoff'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import type { WslOrcadWatch } from '../wsl-orcad-watch'
import {
  orcadLaunchBlockClearsItself,
  orcadLaunchBlockedCause
} from '../../../managed-server/activation/orcad-launch-blocked'

/** A ready connection with a held watch re-reads only the running list this often. */
export const WSL_ORCAD_HEARTBEAT_MS = 120_000

export type WslOrcadTimer = { cancel(): void }

export type WslOrcadLivenessDependencies = {
  manager: Pick<
    WslOrcadConnectionManager,
    'ensure' | 'get' | 'publish' | 'close' | 'retireListener'
  >
  /**
   * A settled read for `distro`: never a list probed while it may still be stopping. With
   * `exitedAt`, also only a probe started once that exit's settle window has passed.
   */
  readRunning: (target: {
    distro: string
    exitedAt?: number | null
    /** Only a probe started at or after this instant (monotonic) may answer; a cached list won't. */
    probedAfter?: number
    /** What asked. A routine heartbeat may take recent proof the distro runs instead of a fresh list. */
    trigger?: Trigger
    /** A held watch proves orcad, so a stop since the last list would have fired it. */
    watchProving?: boolean
  }) => Promise<WslRunningDistrosRead>
  readIdentity: (distro: string, orcadPid: number | null) => Promise<WslGuestIdentity | null>
  openWatch: (connection: WslOrcadConnection) => Promise<WslOrcadWatch>
  collectCensus: (connection: WslOrcadConnection) => Promise<OrcadTerminalCensus>
  /** The distro's orcad closed its sockets saying it stopped idle (#46567). */
  wasIdleStopped?: (distro: string) => boolean
  /** A WSL project or terminal the user can see is open on this distro. */
  hasUserVisibleWork: (distro: string) => boolean | Promise<boolean>
  /** Recovery reconnects only into a distro confirmed running right before it spawns. */
  requireRunning?: (distro: string) => Promise<boolean>
  /** Throws when a background sequence on `distro` heard, or now proves, a stop (recovery's arm). */
  assertStillRunning?: (distro: string) => Promise<void>
  deferUntilRunning: (distro: string, key: string, task: () => unknown) => (() => void) | void
  /** The distro holder's `ensureHeld`; called only while the distro is confirmed running, so it never boots. */
  ensureHolder?: (distro: string) => Promise<unknown>
  subscribePower?: (listener: SystemPowerLifecycleListener) => () => void
  monotonicNow?: () => number
  schedule?: (delayMs: number, task: () => void) => WslOrcadTimer
  random?: () => number
  heartbeatMs?: number
}

export type Trigger = WslLivenessTrigger | 'heartbeat'

export type Supervised = {
  distro: string
  key: string
  generation: number
  expected: WslLivenessEvidence['expected']
  watch: WslOrcadWatch | null
  timer: WslOrcadTimer | null
  /** Ends a recovery's backoff wait early once the distro stops being supervised. */
  wakeWait: (() => void) | null
  backoff: WslOrcadReconnectBackoff
  verifyStreak: number
  busy: boolean
  pending: Trigger | null
  state: WslOrcadConnectionStatus['state'] | null
  lastBeatMs: number
  /** When a watch or holder last exited; a running list read soon after may still be stale. */
  lastExitMs: number | null
  /** Withdraws the stop's wait for a running distro, so a stopped or removed host stops asking. */
  cancelDeferral: (() => void) | null
  /** A launch check that can never clear by itself: no background launch until the user or a state change. */
  launchRefusal: Error | null
  /** When the first bridge orcad's port refused since the last ready was opened. */
  refusedBridgeOpenedAt: number | null
}

/** The distro's supervised entry, created on first use. */
export function supervisedEntryFor(
  supervised: Map<string, Supervised>,
  distro: string,
  nowMs: number,
  random?: () => number
): Supervised {
  const key = wslDistroHolderKey(distro)
  const existing = supervised.get(key)
  if (existing) {
    return existing
  }
  const entry = newSupervised(distro, key, nowMs, new WslOrcadReconnectBackoff(random))
  supervised.set(key, entry)
  return entry
}

function newSupervised(
  distro: string,
  key: string,
  nowMs: number,
  backoff: WslOrcadReconnectBackoff
): Supervised {
  return {
    distro: distro.trim(),
    key,
    generation: 0,
    expected: { distroInstance: null, orcad: null },
    watch: null,
    timer: null,
    wakeWait: null,
    backoff,
    verifyStreak: 0,
    busy: false,
    pending: null,
    state: null,
    lastBeatMs: nowMs,
    lastExitMs: null,
    cancelDeferral: null,
    launchRefusal: null,
    refusedBridgeOpenedAt: null
  }
}

/** Background work never relaunches past a held refusal; any user connect (no-boot too) retries it. */
export function admitSupervisedConnect(entry: Supervised, background: boolean): void {
  if (background && entry.launchRefusal) {
    throw entry.launchRefusal
  }
  entry.launchRefusal = null
  if (!background) {
    entry.refusedBridgeOpenedAt = null
  }
}

/**
 * Holds a refusal whose check can never clear by itself (`orcadLaunchBlockClearsItself`), as the error the connect met (an
 * update's deferral keeps its Update/Force hints); the next allowed relaunch starts a fresh ladder.
 * A self-clearing check past its retry cap ends only its own ladder, as before.
 */
export function noteSupervisedLaunchRefusal(
  entry: Supervised,
  error: unknown,
  generation: number
): void {
  const blocked = orcadLaunchBlockedCause(error)
  if (
    entry.generation === generation &&
    error instanceof Error &&
    blocked &&
    !blocked.retry &&
    !orcadLaunchBlockClearsItself(blocked.reason)
  ) {
    // Only when the hold starts: a ladder still running must keep counting toward its give-up.
    if (!entry.launchRefusal) {
      entry.backoff.reset()
    }
    entry.launchRefusal = error
  }
}

/**
 * Our own orcad serves (its process identity matched, not just its port): a held refusal no longer
 * describes the host. Another user's server can answer the slot's port, so a port alone proves nothing.
 */
export function forgetRefusalOnceOrcadProven(entry: Supervised): void {
  if (entry.expected.orcad !== null) {
    entry.launchRefusal = null
  }
}

/** Cancels the entry's timer, wake wait and running deferral, and closes its watch. */
export function disarmSupervised(entry: Supervised): void {
  entry.timer?.cancel()
  entry.timer = null
  entry.wakeWait?.()
  entry.wakeWait = null
  entry.watch?.close()
  entry.watch = null
  entry.cancelDeferral?.()
  entry.cancelDeferral = null
}

/** An idle stop waits only for the user; any other stop also for a running distro (#46567). */
function deferSupervisedUntilRunning(
  entry: Supervised,
  deps: Pick<WslOrcadLivenessDependencies, 'wasIdleStopped' | 'deferUntilRunning'>,
  verify: () => unknown
): void {
  entry.cancelDeferral = deps.wasIdleStopped?.(entry.distro)
    ? null
    : (deps.deferUntilRunning(entry.distro, `wsl-orcad-liveness:${entry.key}`, verify) ?? null)
}

/** A stopped distro ends every process in it, so its server's exit is no crash of that server. */
export function forgetExitsWithDistro(entry: Supervised): void {
  getManagedOrcadCrashLoopBrake().forget(defaultWslOrcadEnvironmentId(entry.distro))
}

/**
 * A confirmed stop: publish it once (holder and watch exit together), retire the listener, and
 * stay down, even with visible work, until the user or (with `verify`) a running distro.
 */
export async function retireStoppedSupervised(
  entry: Supervised,
  deps: Pick<WslOrcadLivenessDependencies, 'manager' | 'wasIdleStopped' | 'deferUntilRunning'>,
  publish: (status: WslOrcadConnectionStatus) => void,
  verify: (() => unknown) | null
): Promise<void> {
  disarmSupervised(entry)
  entry.launchRefusal = null
  forgetExitsWithDistro(entry)
  if (entry.state !== 'distro-stopped') {
    publish({ state: 'distro-stopped', terminals: 'exited', recovering: false })
  }
  if (verify) {
    // Seen stopped: whatever starts it later is not the bridge refused before.
    forgetExplainedRefusals(entry)
  }
  // Read before the retire: a connect starting during it must make the deferred verify a no-op.
  const { generation } = entry
  await deps.manager.retireListener(entry.distro)
  if (verify) {
    deferSupervisedUntilRunning(entry, deps, () => entry.generation === generation && verify())
  }
}

// Covers the exit settle and the re-read after it, with room for a slow running-list read.
const EXIT_VERDICT_WINDOW_MS = EXIT_SETTLE_MS * 10

/**
 * A verdict is in progress, or the watch or holder just exited: a stopping distro can still be
 * listed as running, so a reconnect now could boot it again.
 */
export function isSupervisedSettling(entry: Supervised | undefined, nowMs: number): boolean {
  if (!entry) {
    return false
  }
  return (
    entry.busy ||
    entry.pending !== null ||
    (entry.lastExitMs !== null && nowMs - entry.lastExitMs < EXIT_VERDICT_WINDOW_MS)
  )
}

/** Any watch or holder exit, a clean one (code 0 from `wsl --shutdown`) included. */
export function isWatchOrHolderExit(trigger: Trigger): boolean {
  return trigger !== 'heartbeat' && trigger.source !== 'verify'
}

export function noteSupervisedExit(entry: Supervised, trigger: Trigger, nowMs: number): void {
  if (isWatchOrHolderExit(trigger)) {
    entry.lastExitMs = nowMs
    // An exit during a recovery backoff ends that recovery, so the exit re-reads the list now.
    if (entry.busy && entry.wakeWait) {
      entry.generation += 1
      entry.wakeWait()
    }
  }
}

/** Orcad's port refused a desktop socket; true when nothing else is already deciding why. */
export function noteSupervisedRefusal(entry: Supervised, openedAt: number): boolean {
  entry.refusedBridgeOpenedAt ??= openedAt
  // Unwatched, a connect, a recovery or a scheduled verify already decides.
  if (entry.watch === null) {
    return false
  }
  // The running check may have read before this refusal; a pending exit re-reads anyway.
  if (entry.busy && (entry.pending === null || entry.pending === 'heartbeat')) {
    entry.pending = { source: 'verify' }
  }
  return !entry.busy
}

/** A verdict explained the refusals so far; one that came during its check still has a check pending. */
function forgetExplainedRefusals(entry: Supervised): void {
  if (entry.pending === null) {
    entry.refusedBridgeOpenedAt = null
  }
}

export function noteSupervisedLive(entry: Supervised): void {
  entry.verifyStreak = 0
  forgetRefusalOnceOrcadProven(entry)
  forgetExplainedRefusals(entry)
}

export function noteSupervisedReady(entry: Supervised, nowMs: number, proven: boolean): void {
  entry.state = 'ready'
  if (proven) {
    entry.refusedBridgeOpenedAt = null
  }
  entry.verifyStreak = 0
  entry.backoff.noteReady(nowMs)
}
