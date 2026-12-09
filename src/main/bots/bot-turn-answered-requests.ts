import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { botRequestIdsOf } from './bot-turn-window'
import { readNewestBotActingTurn } from './bot-acting-turn-read'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

/** The bot requests a turn answered, as its provider recorded them (journalTurnAnsweredMessages):
 *  its opener and the sends it steered in, never one the host only scoped to it. None when the
 *  turn's rows can't be read. With `reportFallback`, a turn that answered only agent mail (woken by
 *  a worker's report) works on the requests of the acting turn that ended before it.
 *  `turnId`: the ended turn's id, or a failed request's item id. */
export async function botRequestsTurnAnswered(
  reads: Pick<JournalSqlReads, 'turnAttribution' | 'operationWindow' | 'usageLimitContinuedTurn'>,
  turnId: string,
  isBotRequest: (messageId: string) => boolean,
  { reportFallback }: { reportFallback: boolean }
): Promise<string[]> {
  const attribution = await reads.turnAttribution(turnId, Number.MAX_SAFE_INTEGER)
  const { messages, opener, turnItemId } = attribution
  if (!messages?.length) {
    return []
  }
  const requests = messages.flatMap((item) => botRequestIdsOf(item.body, isBotRequest))
  // Orca's own continue after a usage limit also works on the requests of the turn it continues.
  const continued =
    turnItemId && opener && isUsageLimitContinueMessage(opener.body)
      ? await reads.usageLimitContinuedTurn(turnItemId)
      : null
  if (continued) {
    const carried = await botRequestsTurnAnswered(reads, continued, isBotRequest, {
      reportFallback: false
    })
    return [...new Set([...requests, ...carried])]
  }
  if (requests.length > 0 || !reportFallback || messages.some((item) => !isAgentMail(item.body))) {
    return requests
  }
  // Only which requests it took matters here, not whom they act for.
  const acting = await readNewestBotActingTurn(
    reads,
    {
      isBotRequest,
      botRequestActsFor: () => null,
      conversationActsFor: [],
      conversationWorkspaceId: null
    },
    turnId
  )
  return acting.requestIds
}

const isUsageLimitContinueMessage = (body: AgentJournalItemBody): boolean =>
  body.kind === 'message' &&
  body.role === 'user' &&
  body.blocks.length === 1 &&
  body.blocks[0]?.type === 'text' &&
  body.blocks[0].text === NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE

const isAgentMail = (body: AgentJournalItemBody): boolean =>
  body.kind === 'message' && body.from !== undefined
