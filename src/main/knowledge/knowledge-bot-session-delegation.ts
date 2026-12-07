import { optionalApprovedKnowledgePlugin } from './knowledge-plugin-authority'
import { knowledgeSessionFlushSource } from './knowledge-session-flush-source'
import {
  knowledgeDelegationSchema,
  type KnowledgeDelegation
} from '../../shared/knowledge/knowledge-delegation'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-turn-read'
import { knowledgeAudienceOf } from './knowledge-session-audience'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'

export async function readKnowledgeBotSessionDelegation(
  runtime: OrcaRuntimeService,
  sessionId: string,
  opening?: AgentJournalMessageItem
): Promise<KnowledgeDelegation | null> {
  if (
    !runtime.bots.enabled() ||
    !isOrcaSessionId(sessionId) ||
    !optionalApprovedKnowledgePlugin()
  ) {
    return null
  }
  const bot = botOfSession(runtime.bots, sessionId)
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId)
  const db = runtime.getOrchestrationDb()
  if (!bot || !store || !record || !isBotOwnChat(record, db, store)) {
    return null
  }
  const flush = await knowledgeSessionFlushSource(runtime, sessionId, opening)
  if (flush) {
    return flush
  }
  const current = await readBotTurn(runtime, db, sessionId, opening)
  const rootSessionId = canonicalOrcaSessionId(sessionId)
  const readOnly =
    runtime.lookAround.botOfLook(sessionId) !== null ||
    runtime.lookAround.botOfTidyUp(sessionId) !== null
  return knowledgeDelegationSchema.parse({
    format: 'knowledge-delegation-v1',
    rootSessionId,
    rootTurnKey: current.turn.rootItemId,
    writesEnabled: !readOnly,
    audience: knowledgeAudienceOf({
      botId: bot.id,
      sessionId,
      rootSessionId,
      conversationAskers: current.actsFor,
      turnAskers: current.turn.askers,
      turnKey: current.turn.rootItemId,
      pairedTypist: current.turn.typedByAnother === true,
      readOnly
    })
  })
}
