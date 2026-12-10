/** One re-check timer per distro, replaced whenever its record changes. */
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import { wslMoveOrchestratorTimerDelay } from './wsl-move-orchestrator-transitions'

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
    if (delay === null || disposed) {
      return
    }
    this.timers.set(
      key,
      this.ports.schedule(delay, () => {
        this.timers.delete(key)
        this.fire(record.distro)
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
