/**
 * Per distro, one re-check timer replaced whenever its record changes, and apart from it the
 * re-check of a move that waits for the user to step away, which no other commit replaces.
 */
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import {
  WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS,
  wslMoveIsWaiting,
  wslMoveOrchestratorTimerDelay
} from './wsl-move-orchestrator-transitions'
import { WslMoveOrchestratorAwayWaits } from './wsl-move-orchestrator-away'
import type { WslMoveOrchestratorStepEnd } from './wsl-move-orchestrator-step'

const LONGEST_RECHECK_MS = WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS.at(-1)!

export class WslMoveOrchestratorTimers {
  private readonly timers = new Map<string, () => void>()
  private readonly away: WslMoveOrchestratorAwayWaits

  constructor(
    private readonly ports: Pick<WslMoveOrchestratorPorts, 'now' | 'schedule' | 'track'>,
    private readonly fire: (distro: string) => Promise<void> | void
  ) {
    this.away = new WslMoveOrchestratorAwayWaits(ports, fire)
  }

  /** Re-arms the distro's timer for `record`; none when its state waits only for a trigger. */
  scheduleFor(key: string, record: WslMoveOrchestratorRecord, disposed: boolean): void {
    this.cancelState(key)
    const delay = wslMoveOrchestratorTimerDelay(record, this.ports.now())
    if (delay !== null && !disposed) {
      const { state } = record
      const due = state.kind === 'backoff' ? state.nextAttemptAt : undefined
      this.arm(key, record.distro, delay, due)
    }
  }

  /** Arms the waiting records left with no timer: one that fired while automatic moves were off. */
  resume(records: ReadonlyMap<string, WslMoveOrchestratorRecord>, disposed: boolean): void {
    for (const [key, record] of records) {
      if (!this.timers.has(key)) {
        this.scheduleFor(key, record, disposed)
      }
    }
  }

  /** `notBefore`: a timer can fire a millisecond early, and a step then would learn nothing. */
  private arm(key: string, distro: string, delay: number, notBefore = 0): void {
    this.timers.set(
      key,
      this.ports.schedule(delay, () => {
        this.timers.delete(key)
        const left = notBefore - this.ports.now()
        if (left > 0) {
          this.arm(key, distro, Math.min(left, LONGEST_RECHECK_MS), notBefore)
          return
        }
        void this.fire(distro)
      })
    )
  }

  /**
   * After a step: the away re-check, armed only when the step waited for the user to step away. A
   * waiting move whose own timer ended in a step that learned nothing gets the longest one again.
   */
  afterStep(
    key: string,
    record: WslMoveOrchestratorRecord,
    end: WslMoveOrchestratorStepEnd,
    disposed: boolean
  ): void {
    this.away.afterStep(key, record, end, disposed)
    const unwatched = !this.timers.has(key) && !this.away.waits(key)
    if (wslMoveIsWaiting(record) && unwatched && !disposed) {
      this.arm(key, record.distro, LONGEST_RECHECK_MS)
    }
  }

  takeAwayRecheck(key: string): boolean {
    return this.away.takeRecheck(key)
  }

  /** A dropped record: its timers, and what its away waits kept of the distro. */
  cancel(key: string): void {
    this.cancelState(key)
    this.away.forget(key)
  }

  cancelAll(): void {
    for (const cancel of this.timers.values()) {
      cancel()
    }
    this.timers.clear()
    this.away.cancelAll()
  }

  private cancelState(key: string): void {
    this.timers.get(key)?.()
    this.timers.delete(key)
  }
}
