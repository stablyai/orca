/** Wakes that arrived while their distro was busy, each run once the current step ends. */
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

type QueuedWake = { distro: string; trigger: WslMoveOrchestratorTrigger }

export class WslMoveOrchestratorQueuedWakes {
  private readonly wakes = new Map<string, QueuedWake>()

  /** Keeps a wake, the user's before any other; a timer is absorbed (its step is under way). */
  add(key: string, distro: string, trigger: WslMoveOrchestratorTrigger): void {
    const queued = this.wakes.get(key)?.trigger
    // A connect never replaces a queued open: the step may drop the connect as its own.
    if (queued === 'user') {
      return
    }
    if (
      trigger === 'user' ||
      trigger === 'project-opened' ||
      (trigger === 'project-restored' && queued !== 'project-opened') ||
      (trigger === 'connect' && !queued)
    ) {
      this.wakes.set(key, { distro, trigger })
    }
  }

  /** A choice the user made since their queued Retry took it back. */
  take(key: string, record: WslMoveOrchestratorRecord | undefined): QueuedWake | undefined {
    const wake = this.wakes.get(key)
    this.wakes.delete(key)
    return wake?.trigger === 'user' && !record?.userAsked ? undefined : wake
  }

  /** The connect a step makes itself is no wake: replayed, it would run the same step again. */
  withoutOwnConnects(ports: WslMoveOrchestratorPorts): WslMoveOrchestratorPorts {
    return {
      ...ports,
      prepareHost: async (distro, ...request) => {
        const connects = !ports.isHostReady(distro)
        const readiness = await ports.prepareHost(distro, ...request)
        const key = wslMoveJournalKey(distro)
        if (connects && readiness === 'ready' && this.wakes.get(key)?.trigger === 'connect') {
          this.wakes.delete(key)
        }
        return readiness
      }
    }
  }
}
