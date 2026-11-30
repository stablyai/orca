import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'

/** Stop a settled worker's idle agent now instead of after the idle window. The release rereads open dispatches
 *  under the session lock, so a re-dispatch either keeps the agent or resumes it on delivery. */
export function releaseSettledStructuredWorkerIfIdle(
  processIncarnation: string | null | undefined
): void {
  const rootSessionId = sessionIdFromStructuredWorkerIncarnation(processIncarnation)
  const host = rootSessionId ? getStructuredAgentSessionHost() : null
  if (!rootSessionId || !host) {
    return
  }
  try {
    const located = structuredWorkerSession({ sessionId: rootSessionId })
    if (located.kind === 'here') {
      void host.releaseIdleSession(located.sessionId).catch((error: unknown) => {
        host.deps.logger.warn('releasing a settled worker failed', {
          scope: 'worker-idle-release',
          sessionId: located.sessionId,
          error
        })
      })
    }
  } catch (error) {
    host.deps.logger.warn('releasing a settled worker failed', {
      scope: 'worker-idle-release',
      error
    })
  }
}
