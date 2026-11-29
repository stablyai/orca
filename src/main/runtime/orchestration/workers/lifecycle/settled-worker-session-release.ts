import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredWorkerSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerOwesWork } from '../../terminal-authority/structured-sessions/structured-worker-custody'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'

/** Best-effort idle release of a settled structured worker when no open dispatches remain;
 *  `releaseIdleSession` safely preserves viewed, mid-turn, or busy sessions. */
export function releaseSettledStructuredWorkerIfIdle(
  db: OrchestrationDb,
  processIncarnation: string | null | undefined
): void {
  const rootSessionId = sessionIdFromStructuredWorkerIncarnation(processIncarnation)
  if (!rootSessionId) {
    return
  }
  const host = getStructuredAgentSessionHost()
  if (!host || typeof host.releaseIdleSession !== 'function') {
    return
  }
  const store = host.deps?.store
  const located = store ? structuredWorkerSession({ sessionId: rootSessionId }) : null
  if (located?.kind === 'other-host') {
    return
  }
  const sessionId = located?.kind === 'here' ? located.sessionId : rootSessionId
  const record =
    located?.kind === 'here'
      ? located.record
      : (store?.getConversation?.(sessionId) ?? {
          sessionId,
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: '',
            workspaceKind: 'git-worktree' as const
          }
        })
  if (structuredWorkerOwesWork(db, record)) {
    return
  }
  void host.releaseIdleSession(sessionId).catch((error: unknown) => {
    host.deps?.logger?.warn?.('releasing settled structured worker idle session failed', {
      scope: 'worker-idle-release',
      sessionId,
      error
    })
  })
}
