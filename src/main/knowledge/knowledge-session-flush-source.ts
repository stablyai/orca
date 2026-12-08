import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { KnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { knowledgeFlushStateSchema } from '../../shared/knowledge/knowledge-flush-state'
import { requireStructuredHost } from '../bots/bot-chat-session'

export async function readKnowledgeSessionFlush(
  runtime: OrcaRuntimeService,
  sessionId: string,
  opening?: AgentJournalMessageItem
) {
  const host = await requireStructuredHost(runtime)
  const record = host.deps.store.getRecord(sessionId)
  if (record?.knowledgeFlush === undefined) {
    return null
  }
  const state = knowledgeFlushStateSchema.parse(record.knowledgeFlush)
  if (state.sessionId !== sessionId) {
    return null
  }
  if (state.phase === 'finished' && opening) {
    return null
  }
  const reads = await host.journalReads(sessionId)
  if (state.phase === 'prepared') {
    const command = await reads.submission(state.commandMessageId)
    if (command?.dispatchState !== 'pending') {
      return null
    }
  }
  if (state.phase === 'finished') {
    const prompt = await reads.promptItem('last')
    const send = prompt && (await reads.acceptedSendOfRow(prompt.itemId))
    if (send?.clientMessageId !== state.flushId) {
      return null
    }
  }
  if ((await reads.cursor()).epoch !== state.epoch) {
    return null
  }
  return state
}

export async function knowledgeSessionFlushSource(
  runtime: OrcaRuntimeService,
  sessionId: string,
  opening?: AgentJournalMessageItem
): Promise<KnowledgeDelegation | null> {
  const state = await readKnowledgeSessionFlush(runtime, sessionId, opening)
  return state?.source ? { ...state.source, memoryFlush: { flushId: state.flushId } } : null
}
