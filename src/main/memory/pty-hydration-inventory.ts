import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { errorMessage } from '../../shared/errors/error-message'
import {
  getAllDaemonAdapters,
  type DaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-routing'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'

type HydrationCandidate = {
  info: SessionInfo
  isCurrent: () => boolean
}

type AdapterInventory = {
  adapter: ReturnType<typeof getAllDaemonAdapters>[number]
  complete: boolean
  isActive: () => boolean
  sessions: HydrationCandidate[]
}

type DaemonInventory = {
  complete: boolean
  adapters: AdapterInventory[]
  sessions: HydrationCandidate[]
  dispose: () => void
}

export async function collectPtyHydrationInventory(
  provider: DaemonProvider,
  signal: AbortSignal,
  connectedOnly: boolean
): Promise<DaemonInventory> {
  const cleanup: (() => void)[] = []
  const results = await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter): Promise<AdapterInventory> => {
      try {
        throwIfSignalAborted(signal)
        const observation = connectedOnly ? adapter.observeConnectedSessions(signal) : null
        if (observation) {
          cleanup.push(observation.dispose)
        }
        const sessions = await waitForPromiseWithSignal(
          observation?.sessions ?? adapter.listSessions(),
          signal
        )
        throwIfSignalAborted(signal)
        return {
          adapter,
          complete: observation?.isActive() ?? true,
          isActive: () => observation?.isActive() ?? true,
          sessions: sessions.map((info) => ({
            info,
            isCurrent: () => observation?.isCurrent(info) ?? true
          }))
        }
      } catch (error) {
        throwIfSignalAborted(signal)
        console.warn(
          '[memory] listSessions failed for one adapter during hydration:',
          errorMessage(error)
        )
        return { adapter, complete: false, isActive: () => false, sessions: [] }
      }
    })
  )
  const sessions: HydrationCandidate[] = []
  for (const result of results) {
    for (const session of result.sessions) {
      sessions.push(session)
    }
  }
  return {
    complete: results.length > 0 && results.every((result) => result.complete),
    adapters: results,
    sessions,
    dispose: () => cleanup.forEach((dispose) => dispose())
  }
}

/** Compare complete observations, without making the fresh rows eligible for publication. */
export function sameCurrentPtyHydrationInventory(
  provider: DaemonProvider,
  initial: DaemonInventory,
  refreshed: DaemonInventory
): boolean {
  const adapters = getAllDaemonAdapters(provider)
  if (
    !initial.complete ||
    !refreshed.complete ||
    initial.adapters.length !== refreshed.adapters.length ||
    adapters.length !== refreshed.adapters.length
  ) {
    return false
  }
  return adapters.every((adapter) => {
    const before = initial.adapters.find((entry) => entry.adapter === adapter)
    const after = refreshed.adapters.find((entry) => entry.adapter === adapter)
    if (
      !before?.isActive() ||
      !after?.isActive() ||
      before.sessions.length !== after.sessions.length
    ) {
      return false
    }
    const remaining = new Map(after.sessions.map((row) => [row.info.sessionId, row]))
    return (
      remaining.size === after.sessions.length &&
      before.sessions.every((row) => {
        const next = remaining.get(row.info.sessionId)
        return (
          next !== undefined &&
          row.info.incarnationId === next.info.incarnationId &&
          row.isCurrent() &&
          next.isCurrent() &&
          remaining.delete(row.info.sessionId)
        )
      })
    )
  })
}
