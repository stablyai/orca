/** One re-check timer per distro, replaced whenever its record changes. */
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import { wslMoveOrchestratorTimerDelay } from './wsl-move-orchestrator-transitions'
import {
  WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS,
  type WslMoveOrchestratorStepEnd
} from './wsl-move-orchestrator-step'

export class WslMoveOrchestratorTimers {
  private readonly timers = new Map<string, () => void>()

  constructor(
    private readonly ports: Pick<WslMoveOrchestratorPorts, 'now' | 'schedule'>,
    private readonly fire: (distro: string) => void
  ) {}

  /** Re-arms the distro's timer for `record`; none when its state waits only for a trigger. */
  scheduleFor(key: string, record: WslMoveOrchestratorRecord, disposed: boolean): void {
    this.cancel(key)
    const delay = wslMoveOrchestratorTimerDelay(record, this.ports.now())
    if (delay !== null) {
      this.scheduleIn(key, record.distro, delay, disposed)
    }
  }

  /** A step that waited for the user to step away checks again later. */
  scheduleAfterStep(
    key: string,
    distro: string,
    end: WslMoveOrchestratorStepEnd,
    disposed: boolean
  ): void {
    if (end === 'away') {
      this.scheduleIn(key, distro, WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS, disposed)
    }
  }

  /** Re-arms the distro's timer for a fixed delay, replacing any it had. */
  scheduleIn(key: string, distro: string, delay: number, disposed: boolean): void {
    this.cancel(key)
    if (disposed) {
      return
    }
    this.timers.set(
      key,
      this.ports.schedule(delay, () => {
        this.timers.delete(key)
        this.fire(distro)
      })
    )
  }

  cancel(key: string): void {
    this.timers.get(key)?.()
    this.timers.delete(key)
  }

  cancelAll(): void {
    for (const cancel of this.timers.values()) {
      cancel()
    }
    this.timers.clear()
  }
}
