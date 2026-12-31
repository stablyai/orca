import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isNativeChatUsageLimitContinue } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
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
  reads: Pick<JournalSqlReads, 'turnAttribution' | 'operationWindow' | 'acceptedSendOfRow'>,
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
  let turn = await reads.turnAttribution(turnId, Number.MAX_SAFE_INTEGER)
  const messages = [...(turn.messages ?? [])]
  // A Continue can also take new mail. Keep both sets, even across a restart.
  while (turn.opener && isNativeChatUsageLimitContinue(turn.opener.body)) {
    const parent = (await reads.acceptedSendOfRow(turn.opener.itemId))?.continuesTurnItemId
    if (!parent) {
      break
    }
    turnId = parent
    turn = await reads.turnAttribution(parent, Number.MAX_SAFE_INTEGER)
    messages.push(...(turn.messages ?? []))
  }
  if (!messages.length) {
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
    messages.some((item) => !isAgentMail(item.body) && !isNativeChatUsageLimitContinue(item.body))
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
