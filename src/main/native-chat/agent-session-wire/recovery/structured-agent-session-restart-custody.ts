// Reopen reservations left by an earlier runtime. Readable offers can proceed if reclaim fails.

import type { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export function createRestartCustody(deps: {
  capsule?: Pick<AgentSessionRecoveryCapsule, 'reclaimResumes'>
  enqueue: <T>(operation: () => Promise<T>) => Promise<T>
  logger: StructuredAgentSessionLogger
  now: () => number
  /** When this process started: a live process's later reservations are left to their lease. */
  startedAt: number
}) {
  let reclaim: Promise<void> | undefined
  return {
    reclaim: (): Promise<void> =>
      (reclaim ??= deps.enqueue(async () => {
        for (const attempt of [1, 2]) {
          try {
            await deps.capsule?.reclaimResumes(deps.now(), deps.startedAt)
            return
          } catch {
            deps.logger.warn('reclaiming restart reservations failed', {
              scope: 'restart-offer-reclaim',
              attempt
            })
          }
        }
        reclaim = undefined
      }))
  }
}
