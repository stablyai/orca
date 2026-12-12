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

type DaemonInventory = {
  complete: boolean
  sessions: SessionInfo[]
}

export async function collectPtyHydrationInventory(
  provider: DaemonProvider,
  signal: AbortSignal,
  connectedOnly: boolean
): Promise<DaemonInventory> {
  const results = await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter) => {
      try {
        throwIfSignalAborted(signal)
        const sessions = await waitForPromiseWithSignal<SessionInfo[]>(
          connectedOnly ? adapter.listConnectedSessions(signal) : adapter.listSessions(),
          signal
        )
        throwIfSignalAborted(signal)
        return { complete: true, sessions }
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
  const sessions: SessionInfo[] = []
  for (const result of results) {
    for (const session of result.sessions) {
      sessions.push(session)
    }
  }
  return {
    complete: results.length > 0 && results.every((result) => result.complete),
    sessions
  }
}
