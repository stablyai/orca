import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  knowledgeFlushStateSchema,
  type KnowledgeFlushState
} from '../../../../shared/knowledge/knowledge-flush-state'

export function setAgentSessionKnowledgeFlush(
  record: AgentSessionRecord,
  input: {
    value: KnowledgeFlushState
    expectedFence: number
    expectedFlushId: string | null
    now: number
  }
): AgentSessionRecord {
  const value = knowledgeFlushStateSchema.parse(input.value)
  const prior =
    record.knowledgeFlush === undefined
      ? null
      : knowledgeFlushStateSchema.parse(record.knowledgeFlush)
  if (
    record.lease.runtimeFence !== input.expectedFence ||
    value.sessionId !== record.sessionId ||
    (prior?.flushId ?? null) !== input.expectedFlushId
  ) {
    throw new Error('Knowledge flush session changed before commit')
  }
  return { ...record, knowledgeFlush: value, updatedAt: input.now }
}
