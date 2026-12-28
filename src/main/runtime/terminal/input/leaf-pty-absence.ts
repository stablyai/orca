import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { PROVEN_ABSENT_LEAF_PTY_TTL_MS } from './proven-absent-leaf-pty'
import { pruneExpiredProvenAbsentLeafPtyVerdicts } from './proven-absent-leaf-pty-verdicts'

/** Which graph-mirrored PTYs the controller has proven gone, so a write to them can be refused. */
export class LeafPtyAbsence {
  // Keystroke bursts share a cached proven-absent verdict instead of probing per send.
  private readonly verdicts = new Map<string, number>()
  private readonly probes = new Map<string, Promise<boolean>>()
  private lastPruneAt: number | undefined

  constructor(
    private readonly getController: () => Pick<
      RuntimePtyController,
      'hasPty' | 'probePtyLiveness'
    > | null
  ) {}

  private pruneExpiredVerdicts(now: number): void {
    const lastPruneAt = this.lastPruneAt
    // Per-key expiry stays exact; throttle whole-cache scans on the keystroke path.
    if (
      lastPruneAt !== undefined &&
      now >= lastPruneAt &&
      now - lastPruneAt < PROVEN_ABSENT_LEAF_PTY_TTL_MS
    ) {
      return
    }
    this.lastPruneAt = now
    pruneExpiredProvenAbsentLeafPtyVerdicts(this.verdicts, now, PROVEN_ABSENT_LEAF_PTY_TTL_MS)
  }

  controllerKnowsPtyIsLive(ptyId: string): boolean {
    try {
      return this.getController()?.hasPty?.(ptyId) === true
    } catch {
      // Why: liveness lookup failures are doubt; doubt never gates a write.
      return false
    }
  }

  /** True only on controller-proven absence; live, unknown, and probe errors all answer false. */
  isProvenAbsent(ptyId: string): Promise<boolean> {
    this.pruneExpiredVerdicts(Date.now())
    // Controller hasPty supersedes cached absence; graph-mirrored records can describe a prior process under the same id.
    if (this.controllerKnowsPtyIsLive(ptyId)) {
      this.verdicts.delete(ptyId)
      return Promise.resolve(false)
    }
    const verdictAt = this.verdicts.get(ptyId)
    if (verdictAt !== undefined) {
      if (Date.now() - verdictAt < PROVEN_ABSENT_LEAF_PTY_TTL_MS) {
        return Promise.resolve(true)
      }
      this.verdicts.delete(ptyId)
    }
    const controller = this.getController()
    const probeLiveness = controller?.probePtyLiveness?.bind(controller)
    if (!probeLiveness) {
      return Promise.resolve(false)
    }
    const inFlight = this.probes.get(ptyId)
    if (inFlight) {
      return inFlight
    }
    const probe = (async () => {
      try {
        if ((await probeLiveness(ptyId)) !== false) {
          return false
        }
        const now = Date.now()
        this.pruneExpiredVerdicts(now)
        this.verdicts.set(ptyId, now)
        return true
      } catch {
        // Why: a failed probe is unknown, and unknown never rejects a write.
        return false
      } finally {
        this.probes.delete(ptyId)
      }
    })()
    this.probes.set(ptyId, probe)
    return probe
  }
}
