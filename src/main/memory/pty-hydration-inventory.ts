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

type DaemonInventory = {
  complete: boolean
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
    getAllDaemonAdapters(provider).map(async (adapter) => {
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
          complete: true,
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
        return { complete: false, sessions: [] }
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
    sessions,
    dispose: () => cleanup.forEach((dispose) => dispose())
  }
}
