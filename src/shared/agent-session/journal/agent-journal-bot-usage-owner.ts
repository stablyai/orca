import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { AgentSessionExecutionLocation } from '../lifecycle/agent-session-record'

/** Host-captured admission provenance; absence on older rows proves no ownership. */
export type AgentJournalBotUsageOwner =
  | { kind: 'bot'; botId: string; chatSessionId: string; dispatchId?: string }
  | { kind: 'none' }
  | { kind: 'unknown'; reason: 'host' | 'worker' | 'lineage' | 'unavailable' }

export type AgentJournalBotUsageOwnerCapture = {
  captureBotUsageOwner?: (
    sessionId: string,
    foundingLocation?: AgentSessionExecutionLocation
  ) => AgentJournalBotUsageOwner | null
}

export const AgentJournalBotUsageOwnerSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('bot'),
      botId: z.string().min(1).max(256),
      chatSessionId: z.string().min(1).max(256),
      dispatchId: z.string().min(1).max(256).optional()
    }),
    z.object({ kind: z.literal('none') }),
    z.object({
      kind: z.literal('unknown'),
      reason: z.enum(['host', 'worker', 'lineage', 'unavailable'])
    })
  ])
)
