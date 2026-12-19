import {
  applySpawnAdmission,
  createSpawnAdmissionState,
  decideSpawnAdmission,
  pruneUserResumeBuckets,
  releaseLiveAutomatic,
  resolveSpawnCharge,
  settleSpawnAdmission,
  type SpawnAdmissionState
} from '../../../shared/terminal/pty/admission/host-spawn-admission'
import type { HostTerminalUsage } from '../../../shared/terminal/runtime-policy/terminal-limit-policy'
import {
  DEFAULT_SPAWN_ADMISSION_LIMITS,
  TERMINAL_SPAWN_REFUSED_MESSAGE,
  type AutomaticWorkMode,
  type HostPressureLevel,
  type SpawnAdmissionDecision,
  type SpawnAdmissionLimits,
  type SpawnCharge,
  type SpawnRequestFacts
} from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import { withOtherDaemonsAutomaticWork } from '../../../shared/terminal/pty/admission/host-automatic-work-budget'
import { DEFAULT_MAX_HOST_TERMINALS, HostTerminalLedger } from './host-terminal-ledger'
import { TerminalSpawnDeferredError } from './terminal-spawn-deferred-error'
import type { LegacyRestoreDetails, LegacyRestoreRecords } from './legacy-restore-records'
import { admitRecordingLegacyRestore } from './legacy-restore-admission'
import { TerminalSpawnWaiters } from './terminal-spawn-waiters'
import { hostTerminalCapRefusal, TerminalSpawnHostShare } from './terminal-spawn-host-share'

import type { TerminalSpawnAdmissionMode } from './terminal-spawn-admission-mode'

const RECENT_AUTOMATIC_WORK_MS = 10 * 60_000
// Poll because another daemon releasing a slot cannot wake local waiters.
const OTHER_DAEMON_POLL_MS = 500

export type TerminalSpawnLease = {
  readonly charge: SpawnCharge
  /** The fork published a session; only a live automatic one holds a live-cap slot. */
  commit(sessionId: string, isAlive: boolean): void
  /** The fork never published a session. */
  abandon(): void
}

export type TerminalSpawnGateSnapshot = {
  mode: TerminalSpawnAdmissionMode
  inFlight: Record<SpawnCharge, number>
  liveAutomatic: number
  /** Count live and starting terminals of every charge. */
  terminals: number
  waiting: number
  waited: number
  deferred: number
  refused: number
  hostCapRefused: number
}

type TerminalSpawnGateOptions = {
  log: (event: string, details: Record<string, unknown>) => void
  mode?: TerminalSpawnAdmissionMode
  limits?: SpawnAdmissionLimits
  now?: () => number
  pressure?: () => HostPressureLevel
  automaticWorkMode?: () => AutomaticWorkMode
  /** Runs synchronously before the first automatic fork is admitted. */
  armAutomaticWork?: () => void
  /** The execution host's terminal cap; defaults to capping this daemon alone. */
  resolveMaximum?: () => number
  hostTerminals?: HostTerminalLedger
  /** Retain refused restores for clients that already discarded their own resume records. */
  legacyRestores?: LegacyRestoreRecords
  /** Pending until the first host-pressure reading is in; admission waits for it. */
  pressureReading?: () => Promise<void> | null
}

/** Observe skips pacing, never the host cap; only declared callers can defer into sleeping panes. */
export class TerminalSpawnGate {
  private readonly mode: TerminalSpawnAdmissionMode
  private readonly limits: SpawnAdmissionLimits
  private readonly now: () => number
  private readonly pressure: () => HostPressureLevel
  private readonly automaticWorkMode: () => AutomaticWorkMode
  private readonly state: SpawnAdmissionState
  private readonly liveAutomaticSessions = new Set<string>()
  private readonly host: TerminalSpawnHostShare
  private readonly waiters: TerminalSpawnWaiters
  private waited = 0
  private lastAutomaticAdmitAt: number | null = null
  private deferred = 0
  private refused = 0
  private hostCapRefused = 0

  constructor(private readonly options: TerminalSpawnGateOptions) {
    this.mode = options.mode ?? 'observe'
    this.limits = options.limits ?? DEFAULT_SPAWN_ADMISSION_LIMITS
    this.now = options.now ?? Date.now
    this.pressure = options.pressure ?? (() => 'unknown')
    this.automaticWorkMode = options.automaticWorkMode ?? (() => ({ kind: 'normal' }))
    this.state = createSpawnAdmissionState(this.limits, this.now())
    this.waiters = new TerminalSpawnWaiters(this.now)
    this.host = new TerminalSpawnHostShare(
      options.hostTerminals ??
        new HostTerminalLedger({
          dir: null,
          maxTerminals: DEFAULT_MAX_HOST_TERMINALS,
          log: options.log
        })
    )
  }

  /** Pacing, and at startup the bounded wait for the first pressure reading, add an async
   *  boundary for any intent; callers recheck shutdown after await. */
  admit(
    facts: SpawnRequestFacts,
    cancel?: { signal: AbortSignal; error: () => Error },
    restore?: LegacyRestoreDetails
  ): TerminalSpawnLease | Promise<TerminalSpawnLease> {
    const reading = this.options.pressureReading?.()
    if (reading) {
      return reading.then(() => this.admit(facts, cancel, restore))
    }
    return admitRecordingLegacyRestore(
      () => {
        const maximum = this.options.resolveMaximum?.() ?? this.host.maxTerminals
        const attempt = this.attempt(facts, cancel, false, maximum)
        return attempt.kind === 'lease'
          ? attempt.lease
          : this.admitAfterWait(facts, cancel, attempt)
      },
      this.options.legacyRestores,
      facts,
      restore
    )
  }

  private async admitAfterWait(
    facts: SpawnRequestFacts,
    cancel: { signal: AbortSignal; error: () => Error } | undefined,
    first: { kind: 'wait'; untilMs: number }
  ): Promise<TerminalSpawnLease> {
    let attempt: ReturnType<TerminalSpawnGate['attempt']> = first
    while (attempt.kind === 'wait') {
      await this.waiters.waitForChange(attempt.untilMs, cancel?.signal)
      const maximum = this.options.resolveMaximum?.() ?? this.host.maxTerminals
      attempt = this.attempt(facts, cancel, true, maximum)
    }
    return attempt.lease
  }

  private attempt(
    facts: SpawnRequestFacts,
    cancel: { signal: AbortSignal; error: () => Error } | undefined,
    alreadyWaited: boolean,
    maximum: number
  ): { kind: 'lease'; lease: TerminalSpawnLease } | { kind: 'wait'; untilMs: number } {
    if (cancel?.signal.aborted) {
      throw cancel.error()
    }
    const now = this.now()
    pruneUserResumeBuckets(this.state, this.limits, now)
    const others = this.host.readOthers(now)
    const charge = resolveSpawnCharge(this.state, facts, this.limits, now)
    const decision = decideSpawnAdmission({
      state: withOtherDaemonsAutomaticWork(
        this.state,
        others.automatic,
        this.host.admits,
        this.limits,
        now
      ),
      facts,
      charge,
      pressure: this.pressure(),
      mode: this.automaticWorkMode(),
      limits: this.limits,
      now
    })
    if (this.mode === 'observe' || decision.kind === 'admit') {
      // Reserve first so refused forks cannot be logged as admitted.
      if (!this.host.tryReserve(this.state, maximum)) {
        this.refuseAtHostCap(facts, charge, maximum)
      }
      this.record(decision, charge, facts, !alreadyWaited)
      return { kind: 'lease', lease: this.lease(facts, charge, now) }
    }
    // Refuse at the host cap before spending time in the pacing queue.
    if (
      decision.kind === 'wait' &&
      this.host.terminals(this.state) + 1 + others.terminals > maximum
    ) {
      this.refuseAtHostCap(facts, charge, maximum)
    }
    this.record(decision, charge, facts, !alreadyWaited)
    if (decision.kind === 'defer') {
      throw new TerminalSpawnDeferredError(decision.reason)
    }
    if (decision.kind === 'refuse_retryable') {
      throw new Error(TERMINAL_SPAWN_REFUSED_MESSAGE)
    }
    const otherDaemonHoldsSlot = decision.retryAt === null && others.automatic.inFlight > 0
    return {
      kind: 'wait',
      untilMs: Math.min(
        decision.retryAt ?? (otherDaemonHoldsSlot ? now + OTHER_DAEMON_POLL_MS : Infinity),
        facts.deadlineAt
      )
    }
  }

  onPressureChanged = (): void => this.waiters.wakeAll()
  isLiveAutomatic = (sessionId: string): boolean => this.liveAutomaticSessions.has(sessionId)
  startHostTerminals = (): void => this.host.start()
  stopHostTerminals = (): void => this.host.stop()

  hasRecentAutomaticWork = (now: number = this.now()): boolean =>
    this.lastAutomaticAdmitAt !== null && now - this.lastAutomaticAdmitAt < RECENT_AUTOMATIC_WORK_MS

  adoptLiveSessions(sessions: readonly { sessionId: string; automatic: boolean }[]): void {
    if (sessions.length === 0) {
      return
    }
    let armedAny = false
    for (const { sessionId, automatic } of sessions) {
      this.host.addLive(sessionId)
      if (automatic && !this.liveAutomaticSessions.has(sessionId)) {
        this.liveAutomaticSessions.add(sessionId)
        this.state.liveAutomatic += 1
        armedAny = true
      }
    }
    if (armedAny) {
      this.options.armAutomaticWork?.()
    }
    this.host.publish(this.state)
  }

  onSessionExit(sessionId: string): void {
    const wasLive = this.host.removeLive(sessionId)
    const wasLiveAutomatic = this.liveAutomaticSessions.delete(sessionId)
    if (wasLiveAutomatic) {
      releaseLiveAutomatic(this.state)
    }
    if (wasLive || wasLiveAutomatic) {
      this.host.publish(this.state)
      this.waiters.wakeAll()
    }
  }

  /** Terminals on this machine as the latest admission counted them; reads no ledger. */
  hostTerminalUsage = (): HostTerminalUsage =>
    this.host.usage(this.state, this.options.resolveMaximum?.() ?? this.host.maxTerminals)

  snapshot = (): TerminalSpawnGateSnapshot => ({
    mode: this.mode,
    inFlight: { ...this.state.inFlight },
    liveAutomatic: this.state.liveAutomatic,
    terminals: this.host.terminals(this.state),
    waiting: this.waiters.size,
    waited: this.waited,
    deferred: this.deferred,
    refused: this.refused,
    hostCapRefused: this.hostCapRefused
  })

  private refuseAtHostCap(facts: SpawnRequestFacts, charge: SpawnCharge, maximum: number): never {
    this.hostCapRefused += 1
    try {
      this.options.log('host-terminal-cap-reached', {
        charge,
        declaredIntent: facts.declaredIntent,
        terminals: this.host.terminals(this.state),
        maxTerminals: maximum
      })
    } catch {
      // Diagnostics must never change the refusal.
    }
    throw hostTerminalCapRefusal(facts, charge, {
      inUse: this.hostTerminalUsage().terminalsInUse,
      limit: maximum
    })
  }

  private lease(facts: SpawnRequestFacts, charge: SpawnCharge, now: number): TerminalSpawnLease {
    if (charge === 'automatic') {
      this.options.armAutomaticWork?.()
      this.lastAutomaticAdmitAt = now
      this.host.recordAutomaticAdmit(now)
    }
    applySpawnAdmission(this.state, facts, charge, this.limits, now)
    if (charge === 'automatic') {
      this.host.publish(this.state)
    }
    let settled = false
    const settle = (sessionId: string | null, isAlive: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      const becameLive = charge === 'automatic' && isAlive && sessionId !== null
      settleSpawnAdmission(this.state, charge, becameLive)
      if (becameLive) {
        this.liveAutomaticSessions.add(sessionId)
      }
      if (isAlive && sessionId !== null) {
        this.host.addLive(sessionId)
      }
      this.host.publish(this.state)
      this.waiters.wakeAll()
    }
    return {
      charge,
      commit: (sessionId, isAlive) => settle(sessionId, isAlive),
      abandon: () => settle(null, false)
    }
  }

  private record(
    d: SpawnAdmissionDecision,
    charge: SpawnCharge,
    facts: SpawnRequestFacts,
    first: boolean
  ): void {
    if ((d.kind === 'admit' && charge === 'interactive') || !first) {
      return
    }
    this.waited += d.kind === 'wait' ? 1 : 0
    this.deferred += d.kind === 'defer' ? 1 : 0
    this.refused += d.kind === 'refuse_retryable' ? 1 : 0
    try {
      this.options.log(this.mode === 'observe' ? 'spawn-admission-observed' : 'spawn-admission', {
        decision: d.kind,
        ...(d.kind === 'defer' ? { reason: d.reason } : {}),
        charge,
        declaredIntent: facts.declaredIntent,
        inFlightAutomatic: this.state.inFlight.automatic,
        liveAutomatic: this.state.liveAutomatic
      })
    } catch {}
  }
}
