import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { MODEL_RELAY_CONTINUE_MESSAGE } from '../../../shared/bots/bot-model-relay'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { JournalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import type { BotActingTurnLookups } from '../access/bot-request-asker'
import { mailIdsOf } from '../turns/bot-turn-window'
import { readNewestBotActingTurn } from '../turns/bot-acting-turn-read'

/** The bot requests a turn answered, as its provider recorded them (journalTurnAnsweredMessages):
 *  its opener and the sends it steered in, never one the host only scoped to it. None when the
 *  turn's rows can't be read. With `reportFallback`, a turn that answered only agent mail (woken by
 *  a worker's report) works on the requests of the acting turn that ended before it.
 *  `turnId`: the ended turn's id, or a failed request's item id. */
export async function botRequestsTurnAnswered(
  reads: Pick<JournalSqlReads, 'turnAttribution' | 'operationWindow'>,
  turnId: string,
  requestIdsOf: BotActingTurnLookups['requestIdsOf'],
  {
    reportFallback,
    parentRequestOf
  }: {
    reportFallback: boolean
    /** Parent request answered by a child whose reply or notice woke this turn, so intervening
     *  request turns never strand it. */
    parentRequestOf?: (messageId: string) => string | null
  }
): Promise<string[]> {
  const { messages } = await reads.turnAttribution(turnId, Number.MAX_SAFE_INTEGER)
  if (!messages?.length) {
    return []
  }
  const direct: string[] = []
  const wokenParents: string[] = []
  for (const item of messages) {
    for (const messageId of mailIdsOf(item.body)) {
      const ids = requestIdsOf(messageId)
      if (ids.length > 0) {
        ids.forEach((id) => direct.push(id))
      } else if (reportFallback && parentRequestOf) {
        const parentId = parentRequestOf(messageId)
        if (parentId) {
          requestIdsOf(parentId).forEach((id) => wokenParents.push(id))
        }
      }
    }
  }
  // Only a direct incoming request preempts the acting-turn fallback; a mail-only child wake must
  // still carry any deferred acting handoff from the prior turn alongside the woken parent.
  if (
    direct.length > 0 ||
    !reportFallback ||
    messages.some((item) => !isAgentMail(item.body) && !isUsageLimitContinueOpener(item.body))
  ) {
    return [...new Set([...direct, ...wokenParents])]
  }
  // Only which requests it took matters here, not whom they act for.
  const acting = await readNewestBotActingTurn(
    reads,
    {
      requestIdsOf,
      botRequestActsFor: () => null,
      conversationActsFor: [],
      conversationWorkspaceId: null
    },
    turnId
  )
  return [...new Set([...wokenParents, ...acting.requestIds])]
}

const isAgentMail = (body: AgentJournalItemBody): boolean =>
  body.kind === 'message' && body.from !== undefined

const isUsageLimitContinueOpener = (body: AgentJournalItemBody): boolean =>
  body.kind === 'message' &&
  body.role === 'user' &&
  body.blocks.length === 1 &&
  body.blocks[0].type === 'text' &&
  (body.blocks[0].text === NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE ||
    body.blocks[0].text === MODEL_RELAY_CONTINUE_MESSAGE)
