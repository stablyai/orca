/**
 * Orca's own moves that wait for the user to step away: re-checked every few minutes on a timer of
 * their own (no other commit replaces it), only while a move is due (a distro that last found
 * nothing to move waits for its next wake), and reported at most once a day per distro.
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
    private readonly fire: (distro: string) => void
  ) {}

  /** Arms the re-check after a step that waited for the user to step away; cancels it otherwise. */
  afterStep(
    key: string,
    record: WslMoveOrchestratorRecord,
    end: WslMoveOrchestratorStepEnd,
    disposed: boolean
  ): void {
    this.cancel(key)
    if (!end || !wslMoveDue(record) || disposed) {
      return
    }
    this.timers.set(
      key,
      this.ports.schedule(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS, () => {
        this.timers.delete(key)
        this.rechecks.add(key)
        this.fire(record.distro)
      })
    )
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

/** A state whose next step would move something; idle and done ones found nothing last time. */
function wslMoveDue(record: WslMoveOrchestratorRecord): boolean {
  return record.state.kind !== 'idle' && record.state.kind !== 'done'
}
