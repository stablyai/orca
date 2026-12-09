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
    failed: async (error: unknown): Promise<void> => {
      if (!opened || !isAgentSessionPreSpawnError(error)) {
        return
      }
      const now = context.now()
      for (const botId of opened.botIds) {
        await context.deps.store.botBudgets.markUnavailable({
          botId,
          sourceId: `structured-session:${sessionId}`,
          incarnation: String(opened.fence),
          now,
          active: false,
          neverStarted: true
        })
      }
    }
  }
}
