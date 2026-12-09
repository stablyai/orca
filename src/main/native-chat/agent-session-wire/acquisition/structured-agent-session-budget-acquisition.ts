import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isAgentSessionPreSpawnError } from '../providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'

export function structuredAgentSessionBudgetAcquisition(
  context: StructuredAgentSessionAttachContext,
  sessionId: string
) {
  let opened: { fence: number; botIds: string[] } | undefined
  return {
    acquiring: async (record: AgentSessionRecord): Promise<void> => {
      const observedAt = context.now()
      const owner = context.deps.captureBotUsageOwner?.(sessionId, record.location, record) ?? null
      const botIds = await context.deps.store.botBudgets.beginUnmeteredSource({
        sessionId,
        fence: record.lease.runtimeFence,
        owner,
        observedAt
      })
      opened = { fence: record.lease.runtimeFence, botIds }
    },
    failed: async (
      error: unknown,
      onFailure?: (error: unknown) => void | Promise<void>
    ): Promise<void> => {
      const failures: unknown[] = []
      if (opened && isAgentSessionPreSpawnError(error)) {
        const now = context.now()
        for (const botId of opened.botIds) {
          try {
            await context.deps.store.botBudgets.markUnavailable({
              botId,
              sourceId: `structured-session:${sessionId}`,
              incarnation: String(opened.fence),
              now,
              active: false,
              neverStarted: true
            })
          } catch (cleanupError) {
            failures.push(cleanupError)
          }
        }
      }
      try {
        await onFailure?.(error)
      } catch (callbackError) {
        failures.push(callbackError)
      }
      if (failures.length === 1) {
        throw failures[0]
      }
      if (failures.length > 1) {
        throw new AggregateError(failures, 'agent session acquisition failure callbacks failed')
      }
    }
  }
}
