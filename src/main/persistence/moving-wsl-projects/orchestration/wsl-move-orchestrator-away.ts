/**
 * Orca's own moves that wait for the user to step away: re-checked every few minutes on a timer of
 * their own (no other commit replaces it) while the last step waited for that, or could not yet
 * tell whether the distro runs, and reported at most once a day per distro.
 */
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import type { WslMoveOrchestratorStepEnd } from './wsl-move-orchestrator-step'

/** Ms between checks while Orca's own move waits for the user to step away. */
export const WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS = 5 * 60_000
const REPORT_EVERY_MS = 24 * 60 * 60_000

export class WslMoveOrchestratorAwayWaits {
  private readonly timers = new Map<string, () => void>()
  /** Distros whose next timer step is the re-check, which fired it. */
  private readonly rechecks = new Set<string>()
  private readonly reported = new Map<string, number>()

  constructor(
    private readonly ports: Pick<WslMoveOrchestratorPorts, 'now' | 'schedule' | 'track'>,
    /** Settles once the trigger ran its step, or absorbed the wake. */
    private readonly fire: (distro: string) => Promise<void> | void
  ) {}

  /** Arms the re-check after a step that waited (see the step's end); cancels it otherwise. */
  afterStep(
    key: string,
    record: WslMoveOrchestratorRecord,
    end: WslMoveOrchestratorStepEnd,
    disposed: boolean
  ): void {
    this.cancel(key)
    if (!end || disposed) {
      return
    }
    this.timers.set(
      key,
      this.ports.schedule(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS, () => {
        this.timers.delete(key)
        // The step takes the mark as it starts; a wake absorbed (busy distro, Stage 2 off) drops it.
        this.rechecks.add(key)
        void Promise.resolve(this.fire(record.distro)).finally(() => this.rechecks.delete(key))
      })
    )
    if (!('away' in end)) {
      return
    }
    const now = this.ports.now()
    const last = this.reported.get(key)
    if (last === undefined || now - last >= REPORT_EVERY_MS) {
      this.reported.set(key, now)
      this.ports.track('timer', record, undefined, { kind: 'away-wait', presence: end.away })
    }
  }

  /** Whether this timer step is the re-check (consumed once). */
  takeRecheck(key: string): boolean {
    return this.rechecks.delete(key)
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
