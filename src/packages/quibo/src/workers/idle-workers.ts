import type { HostAdapter, HostAgent } from '../bridge/host-contract'
import { compactTargetError, type CompactTarget } from './session-context'
import { parseWorkerName } from './worker-list'

export const IDLE_AFTER_MS = 20 * 60_000
// Without a transcript, a longer unwatched gap could hide a whole turn.
const MAX_UNWATCHED_MS = 60_000

export type IdleTarget = CompactTarget
export type IdleWorker = { target: IdleTarget; idleMs: number }
export type CloseResult = { closed: string[]; skipped: { name: string; reason: string }[] }

export type IdleTrackerOptions = {
  activityAt: (agent: HostAgent) => Promise<number | null>
  now?: () => number
}

export function createIdleTracker({ activityAt, now = Date.now }: IdleTrackerOptions) {
  const seen = new Map<string, { idleFrom: number; busyAt: number; at: number }>()

  /** How long a worker has been idle for certain, or null when it is not an idle worker. */
  async function idleMs(agent: HostAgent): Promise<number | null> {
    if (!agent.name || !parseWorkerName(agent.name)) {
      return null
    }
    const key = JSON.stringify([agent.paneId, agent.name, agent.session?.value])
    const written = await activityAt(agent)
    const at = now()
    const last = seen.get(key)
    if (!agent.alive || (agent.status !== 'idle' && agent.status !== 'done')) {
      seen.set(key, { idleFrom: at, busyAt: at, at })
      return null
    }
    const watched = last && at - last.at <= MAX_UNWATCHED_MS
    const entry = { idleFrom: watched ? last.idleFrom : at, busyAt: last?.busyAt ?? 0, at }
    seen.set(key, entry)
    return at - (written === null ? entry.idleFrom : Math.max(written, entry.busyAt))
  }

  async function idleWorkers(agents: readonly HostAgent[]): Promise<IdleWorker[]> {
    const found = await Promise.all(
      agents.map(async (agent) => {
        const ms = await idleMs(agent)
        if (ms === null || ms <= IDLE_AFTER_MS) {
          return null
        }
        const target = {
          paneId: agent.paneId,
          name: agent.name!,
          session: agent.session?.value ?? null
        }
        return { target, idleMs: ms }
      })
    )
    return found.filter((worker) => worker !== null)
  }

  /** Closes the confirmed targets that are still idle, each re-read right before its close. */
  async function closeIdle(
    host: Pick<HostAdapter, 'agents' | 'close'>,
    targets: readonly IdleTarget[]
  ): Promise<CloseResult> {
    const result: CloseResult = { closed: [], skipped: [] }
    for (const target of targets) {
      const skip = (reason: string) => result.skipped.push({ name: target.name, reason })
      try {
        const agents = await host.agents()
        const changed = compactTargetError(agents, target)
        const agent = agents.find((candidate) => candidate.paneId === target.paneId)
        const ms = agent && !changed ? await idleMs(agent) : null
        if (changed || ms === null || ms <= IDLE_AFTER_MS) {
          skip(changed ?? 'No longer idle')
          continue
        }
        await host.close(target.paneId)
        result.closed.push(target.name)
      } catch (error) {
        skip(error instanceof Error ? error.message : 'Cannot close the pane')
      }
    }
    return result
  }

  return { idleWorkers, closeIdle }
}
