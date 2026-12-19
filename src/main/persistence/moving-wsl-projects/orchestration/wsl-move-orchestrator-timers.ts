/**
 * Per distro, one re-check timer replaced whenever its record changes, and apart from it the
 * re-check of a move that waits for the user to step away, which no other commit replaces.
 */
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import { wslMoveOrchestratorTimerDelay } from './wsl-move-orchestrator-transitions'
import { WslMoveOrchestratorAwayWaits } from './wsl-move-orchestrator-away'
import type { WslMoveOrchestratorStepEnd } from './wsl-move-orchestrator-step'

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
      this.timers.set(
        key,
        this.ports.schedule(delay, () => {
          this.timers.delete(key)
          void this.fire(record.distro)
        })
      )
    }
  }

  /** After a step: the away re-check, armed only when the step waited for the user to step away. */
  afterStep(
    key: string,
    record: WslMoveOrchestratorRecord,
    end: WslMoveOrchestratorStepEnd,
    disposed: boolean
  ): void {
    this.away.afterStep(key, record, end, disposed)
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
