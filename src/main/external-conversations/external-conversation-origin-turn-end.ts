import { connectorReplyWords } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { connectorPostAttempts } from './connector-post-attempts'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { LinkedConversation } from './external-conversation-links'
import { conversationHeardTurn } from './external-conversation-restart-cuts'
import { legacyTurnWords, turnReply, type RepliedTurnEnd } from './external-conversation-turn-ends'
import {
  openerAnswerDeliveryId,
  opensConversationReport,
  reportClaimMatches
} from './external-conversation-turn-opener'

/** Background-origin follow-up routing, reply words, and live-link claim check for an ended turn. */
export function resolveOriginTurnEnd(input: {
  turn: EndedChatTurn
  linked: LinkedConversation
  origin: 'delivery' | 'local'
  paneKey: string
  ended: { turnId: number | null; at: number }
}) {
  const { turn, linked, origin, paneKey, ended } = input
  const { link } = linked
  const opener = turn.opener ?? turn.latestOpener
  const nonHome = link.bot?.kind !== 'bot-chat'
  const matched =
    origin === 'local' &&
    nonHome &&
    conversationHeardTurn(linked, turn.originOpener, { requireActiveMirror: true })
  const originReported = matched && !turn.turnHasLocalSteer
  const turnId =
    originReported && ended.turnId === null ? (turn.turnStartedAt ?? ended.at) : ended.turnId
  const reported =
    originReported || (origin === 'local' && nonHome && opensConversationReport(opener?.body, link))
  const answerDeliveryId =
    reported &&
    !turn.turnAnsweredOthers &&
    !turn.typedByAnother &&
    !turn.turnHasLocalSteer &&
    !(originReported && turn.originAttributionSuppressed)
      ? openerAnswerDeliveryId((originReported ? turn.originOpener : opener)?.body, link)
      : undefined
  const endOrigin: 'delivery' | 'local' = reported ? 'delivery' : origin
  return {
    reported,
    endFields: {
      turnId,
      origin: endOrigin,
      ...(answerDeliveryId ? { answerDeliveryId } : {})
    },
    words: (replied: Exclude<RepliedTurnEnd, 'told'>): string | null => {
      if (!matched) {
        return legacyTurnWords(turn, link, replied, turnReply(link, turn))
      }
      const start = Math.min(turnId ?? Infinity, turn.turnStartedAt ?? Infinity)
      if (
        !originReported ||
        (Number.isFinite(start) &&
          connectorPostAttempts.since(paneKey, start, ended.at, link.externalId))
      ) {
        return null
      }
      return connectorReplyWords((link.bot ? turn.turnBotProse : turn.turnProse) ?? '', {
        bot: Boolean(link.bot)
      })
    },
    matches: (current?: LinkedConversation): boolean =>
      reportClaimMatches(opener, link, current?.link) &&
      (!matched ||
        (current !== undefined &&
          current.link.source === link.source &&
          current.link.externalId === link.externalId &&
          conversationHeardTurn(current, turn.originOpener, { requireActiveMirror: true })))
  }
}
