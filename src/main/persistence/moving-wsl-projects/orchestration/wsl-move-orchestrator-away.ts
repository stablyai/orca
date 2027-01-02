/**
 * Orca's own moves that wait for the user to step away: re-checked every few minutes on a timer of
 * their own (no other commit replaces it) while the last step waited for that, found the distro
 * stopped or could not tell, and reported at most once a day per distro and `reportSlot`.
 */
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import type {
  WslMoveHostReadiness,
  WslMoveOrchestratorEvent,
  WslMoveOrchestratorPorts
} from './wsl-move-orchestrator-ports'
import { WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS } from './wsl-move-orchestrator-failures'
import type { WslMoveOrchestratorStepEnd } from './wsl-move-orchestrator-step'

/** Ms between checks while Orca's own move waits for the user to step away. */
export const WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS = 5 * 60_000
const REPORT_EVERY_MS = 24 * 60 * 60_000

const REPORT_SLOTS = [
  'user',
  'host-unverified',
  'distro-stopped',
  'host-kept-disconnected',
  'host-failed',
  'relayed-phone',
  'relayed-phone-unreadable'
] as const

/** Phone waits have their own slots: a wait for the user the same day must not hide them. */
function reportSlot(
  end: Exclude<
    WslMoveOrchestratorStepEnd,
    | { held: true }
    | { notRunning: true }
    | { hostFailed: unknown }
    | { keptDisconnected: true }
    | undefined
  >
): (typeof REPORT_SLOTS)[number] {
  if (!('away' in end)) {
    return 'host-unverified'
  }
  return end.away === 'relayed-phone' || end.away === 'relayed-phone-unreadable' ? end.away : 'user'
}

export class WslMoveOrchestratorAwayWaits {
  private readonly timers = new Map<string, () => void>()
  /** Distros whose next timer step is the re-check, which fired it. */
  private readonly rechecks = new Set<string>()
  /** Last report per distro and slot, for at most one a day. */
  private readonly reported = new Map<string, number>()
  /** Re-checks in a row that could not tell whether the distro runs, for their backoff. */
  private readonly unverified = new Map<string, number>()
  private stopped = false

  constructor(
    private readonly ports: Pick<WslMoveOrchestratorPorts, 'now' | 'schedule' | 'track'>,
    /** Settles once the trigger ran its step, or absorbed the wake. */
    private readonly fire: (distro: string) => Promise<void> | void
  ) {}

  /**
   * Arms the re-check after a step that waited (see the step's end), keeps it after a step that
   * learned nothing, and cancels it otherwise. Reads that cannot tell whether the distro runs back
   * off on the unpaused-failure ladder, so a distro whose state stays unreadable is not read every
   * five minutes all day.
   */
  afterStep(
    key: string,
    record: WslMoveOrchestratorRecord,
    end: WslMoveOrchestratorStepEnd,
    disposed: boolean
  ): void {
    if (end && 'held' in end) {
      return
    }
    this.cancel(key)
    const unverified = end && 'unverified' in end ? (this.unverified.get(key) ?? 0) : null
    if (unverified === null) {
      this.unverified.delete(key)
    } else {
      this.unverified.set(key, unverified + 1)
    }
    if (!end || disposed) {
      return
    }
    if ('hostFailed' in end) {
      const event = {
        kind: 'host-failed' as const,
        reason: end.hostFailed,
        step: end.step,
        hang: end.hang,
        wslError: end.wslError,
        sharedServer: end.sharedServer
      }
      this.reportDaily(key, record, 'host-failed', event)
      return
    }
    if ('keptDisconnected' in end) {
      this.reportDaily(key, record, 'host-kept-disconnected', { kind: 'host-kept-disconnected' })
      return
    }
    const delay =
      unverified === null
        ? WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS
        : WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS[
            Math.min(unverified, WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS.length - 1)
          ]
    this.arm(key, record, delay)
    if ('notRunning' in end) {
      this.reportDaily(key, record, 'distro-stopped', { kind: 'distro-stopped' })
      return
    }
    this.reportDaily(
      key,
      record,
      reportSlot(end),
      'away' in end ? { kind: 'away-wait', presence: end.away } : { kind: 'host-unverified' }
    )
  }

  private arm(key: string, record: WslMoveOrchestratorRecord, delay: number): void {
    this.timers.set(
      key,
      this.ports.schedule(delay, () => {
        this.timers.delete(key)
        // The step takes the mark as it starts. A wake absorbed (a step under way, say the state
        // timer's due in the same tick) leaves it: that step may end held, re-arming nothing, so
        // the re-check comes again after the same wait unless a step armed it since. (One that
        // ends otherwise cancels or replaces it.)
        this.rechecks.add(key)
        void Promise.resolve(this.fire(record.distro)).finally(() => {
          if (this.rechecks.delete(key) && !this.timers.has(key) && !this.stopped) {
            this.arm(key, record, delay)
          }
        })
      })
    )
  }

  private reportDaily(
    key: string,
    record: WslMoveOrchestratorRecord,
    slotName: (typeof REPORT_SLOTS)[number],
    event: WslMoveOrchestratorEvent
  ): void {
    const now = this.ports.now()
    const slot = `${slotName}:${key}`
    const last = this.reported.get(slot)
    if (last === undefined || now - last >= REPORT_EVERY_MS) {
      this.reported.set(slot, now)
      this.ports.track('timer', record, undefined, event)
    }
  }

  waits(key: string): boolean {
    return this.timers.has(key)
  }

  /** Whether this timer step is the re-check (consumed once). */
  takeRecheck(key: string): boolean {
    return this.rechecks.delete(key)
  }

  cancel(key: string): void {
    this.timers.get(key)?.()
    this.timers.delete(key)
  }

  /** A dropped record: its re-check goes, and so does what a distro of that name left behind. */
  forget(key: string): void {
    this.cancel(key)
    this.unverified.delete(key)
    for (const slotName of REPORT_SLOTS) {
      this.reported.delete(`${slotName}:${key}`)
    }
  }

  /** On dispose: nothing re-arms after it. */
  cancelAll(): void {
    this.stopped = true
    for (const cancel of this.timers.values()) {
      cancel()
    }
    this.timers.clear()
  }
}

/** Why Orca's own move waits, or nothing when it may go ahead. */
export async function userPresent(
  ports: Pick<WslMoveOrchestratorPorts, 'presence'>
): Promise<WslMoveOrchestratorStepEnd> {
  const presence = await ports.presence()
  return presence === 'away' ? undefined : { away: presence }
}

/** Whether a step whose host was not readied checks again: only Orca's `own` move waits for a stopped distro. */
export function hostNotReady(
  readiness: WslMoveHostReadiness,
  own: boolean,
  awayRecheck: boolean
): WslMoveOrchestratorStepEnd {
  if (own && readiness === 'not-running') {
    return { notRunning: true }
  }
  if (own && readiness === 'kept-disconnected') {
    return { keptDisconnected: true }
  }
  if (typeof readiness === 'object') {
    const { failed, step, hang, wslError, sharedServer } = readiness
    return { hostFailed: failed, step, hang, wslError, sharedServer }
  }
  return (own || awayRecheck) && readiness === 'unverifiable' ? { unverified: true } : undefined
}
