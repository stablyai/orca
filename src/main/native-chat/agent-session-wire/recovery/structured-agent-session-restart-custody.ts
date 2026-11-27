// Which restart reservations this process holds, offering again the ones a gone run left, and
// counting an automatic take when its continuation is sent rather than when it is reserved.

import type { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export function createRestartCustody(deps: {
  capsule?: Pick<AgentSessionRecoveryCapsule, 'reclaimResumes' | 'recordAutomaticTake'>
  enqueue: <T>(operation: () => Promise<T>) => Promise<T>
  logger: StructuredAgentSessionLogger
  now: () => number
  /** When this process started: a live process's later reservations are left to their lease. */
  startedAt: number
}) {
  return {
    /** Before anything reads the offers. Never another action's reservation of this process; a
     *  failed attempt is tried once more, then the row waits for its lease. */
    reclaim: async (required = false): Promise<void> => {
      for (const attempt of [1, 2]) {
        try {
          await deps.enqueue(async () => deps.capsule?.reclaimResumes(deps.now(), deps.startedAt))
          return
        } catch (error) {
          deps.logger.warn('reclaiming restart reservations failed', {
            scope: 'restart-offer-reclaim',
            attempt
          })
          if (required && attempt === 2) {
            throw error
          }
        }
      }
    },
    /** Count toward the rate before admission. A failed write may allow a later duplicate. */
    take: (marker: AgentSessionResumeMarker): Promise<void> =>
      deps
        .enqueue(async () => deps.capsule?.recordAutomaticTake(marker, deps.now()))
        .catch(() => {
          deps.logger.warn('counting an automatic restart take failed', {
            scope: 'restart-offer-take',
            sessionId: marker.sessionId
          })
        })
  }
}
