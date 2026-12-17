import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../shared/concurrency/deadline-settle-notifier'
import { errorMessage } from '../../shared/errors/error-message'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import {
  getAllDaemonAdapters,
  type DaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-routing'

// Leave time in the boot budget for worktree verification and a fresh listing.
const ADAPTER_LIST_BUDGET_MS = 1_500

type DaemonInventory = {
  complete: boolean
  sessions: SessionInfo[]
}

export async function collectSessionInfos(
  provider: DaemonProvider,
  signal: AbortSignal,
  registerVerified: (sessions: SessionInfo[], ambiguous: ReadonlySet<string>) => void,
  onLiveSessions?: () => void
): Promise<DaemonInventory> {
  const seen = new Map<string, SessionInfo>()
  const ambiguous = new Set<string>()
  const results = await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter) => {
      try {
        throwIfSignalAborted(signal)
        const sessions = await waitForPromiseWithSignal(
          beforeDeadline(adapter.listSessions(), monotonicNow() + ADAPTER_LIST_BUDGET_MS),
          signal
        )
        throwIfSignalAborted(signal)
        if (sessions === DEADLINE_PASSED) {
          return false
        }
        if (sessions.length && onLiveSessions) {
          onLiveSessions()
          onLiveSessions = undefined
        }
        if (sessions.length) {
          for (const info of sessions) {
            const prior = seen.get(info.sessionId)
            if (prior && (prior.incarnationId !== info.incarnationId || prior.pid !== info.pid)) {
              ambiguous.add(info.sessionId)
            }
            seen.set(info.sessionId, info)
          }
          registerVerified(sessions, ambiguous)
        }
        return true
      } catch (error) {
        throwIfSignalAborted(signal)
        console.warn(
          '[memory] listSessions failed for one adapter during hydration:',
          errorMessage(error)
        )
        return false
      }
    })
  )
  return {
    complete: results.length > 0 && results.every(Boolean),
    sessions: [...seen.values()].filter((info) => !ambiguous.has(info.sessionId))
  }
}
