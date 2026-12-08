import { knowledgeFlushStateSchema } from '../../../../shared/knowledge/knowledge-flush-state'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'

export async function idleCompactionFlushStillPending(
  record: AgentSessionRecord | null,
  journal: AgentSessionJournal
): Promise<boolean> {
  const flush = knowledgeFlushStateSchema.safeParse(record?.knowledgeFlush)
  if (!flush.success || flush.data.epoch !== journal.cursor().epoch) {
    return false
  }
  if (flush.data.phase === 'prepared') {
    return true
  }
  const window = await journal.reads.operationWindow({
    operationIds: [flush.data.commandMessageId],
    anchorsOnly: true,
    throughAnchoredTurns: true,
    withoutTurnAhead: true,
    turnShape: true
  })
  return !window.snapshot.items.some(
    (item) =>
      item.agentId === undefined &&
      item.body.kind === 'turn' &&
      item.body.turnId === `compact:${flush.data.commandMessageId}` &&
      item.body.state !== 'running'
  )
}
