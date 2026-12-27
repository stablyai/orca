/** Wakes that arrived while their distro was busy, each run once the current step ends. */
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

/** The offer to move to a replaced distro's host: `shown` when a plain Retry came while it stood. */
export type WslMoveNewHostOffer = 'taken' | 'shown' | null

export type WslMoveOrchestratorWake = {
  distro: string
  trigger: WslMoveOrchestratorTrigger
  newHost: WslMoveNewHostOffer
}

export class WslMoveOrchestratorQueuedWakes {
  private readonly wakes = new Map<string, WslMoveOrchestratorWake>()

  /** Keeps a wake, the user's before any other; a timer is absorbed (its step is under way). */
  add(key: string, wake: WslMoveOrchestratorWake): void {
    const { trigger } = wake
    const queued = this.wakes.get(key)?.trigger
    // A connect never replaces a queued open: the step may drop the connect as its own.
    // Nor does a second Retry replace the first, which may be the Move to a new host.
    if (queued === 'user') {
      return
    }
    if (
      trigger === 'user' ||
      trigger === 'project-opened' ||
      (trigger === 'project-restored' && queued !== 'project-opened') ||
      (trigger === 'connect' && !queued)
    ) {
      this.wakes.set(key, wake)
    }
  }

  /** A choice the user made since their queued Retry takes it back. */
  recordStored(key: string, { userAsked }: Pick<WslMoveOrchestratorRecord, 'userAsked'>): void {
    if (!userAsked && this.wakes.get(key)?.trigger === 'user') {
      this.wakes.delete(key)
    }
  }

  take(key: string): WslMoveOrchestratorWake | undefined {
    const wake = this.wakes.get(key)
    this.wakes.delete(key)
    return wake
  }

  /** The connect a step makes itself is no wake: replayed, it would run the same step again. */
  withoutOwnConnects(ports: WslMoveOrchestratorPorts): WslMoveOrchestratorPorts {
    return {
      ...ports,
      prepareHost: async (distro, ...request) => {
        const connects = !ports.isHostReady(distro)
        const readiness = await ports.prepareHost(distro, ...request)
        const key = wslMoveJournalKey(distro)
        const tried =
          readiness === 'ready' || (typeof readiness === 'object' && !ports.isHostReady(distro))
        if (connects && tried && this.wakes.get(key)?.trigger === 'connect') {
          this.wakes.delete(key)
        }
        return readiness
      }
    }
  }
}
