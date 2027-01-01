import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { connectorReplyWords } from '#shared/agent-session/journal/journal-connector-reply-turn'
import type { ConnectorWorkLink } from '#shared/connector-work-link-contract'
import { connectorPostAttempts } from './connector-post-attempts'
import type { ChatTurnsDeps } from './external-conversation-chat-turns-deps'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { LinkedConversation } from './external-conversation-links'
import { conversationHeardTurn } from './external-conversation-restart-cuts'
import {
  endAdoptedTurn,
  endSlackSwitch,
  endRepliedTurn,
  legacyTurnWords,
  readTurnWithoutShown,
  turnReply,
  type ChatTurnEnd,
  type RepliedTurnEnd,
  type SlackMirrorTurn
} from './external-conversation-turn-ends'
import {
  openerAnswerDeliveryId,
  opensRequest,
  opensConversationReport,
  reportClaimMatches,
  stampedRequests
} from './external-conversation-turn-opener'

/** Whether one person Orca can name asked everything these messages ask, carried ones included. */
function askedByOnePerson(openers: readonly (AgentJournalRenderItem | null | undefined)[]) {
  const people = openers.flatMap((opener) => {
    const { asker, carriedAskers = [] } = opener?.body.kind === 'message' ? opener.body : {}
    return [asker, ...carriedAskers]
  })
  const [first] = people
  return people.every(
    (by) => first && by && !by.app && by.source === first.source && by.userId === first.userId
  )
}

/** One reply can answer several requests: the conversation must have heard each, from one person. */
function heardOrigins(linked: LinkedConversation, turn: EndedChatTurn): boolean {
  const { originOpener, otherOriginOpeners = [] } = turn
  const openers = [originOpener, ...otherOriginOpeners]
  return (
    openers.every((opener) =>
      conversationHeardTurn(linked, opener, { requireActiveMirror: true })
    ) &&
    (otherOriginOpeners.length === 0 || askedByOnePerson(openers))
  )
}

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
  const matched = origin === 'local' && nonHome && heardOrigins(linked, turn)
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
  // By the journal: a delivery's mark is gone after a restart.
  const own = reported || opensRequest(link, turn.opener ?? null)
  const endOrigin: 'delivery' | 'local' = own ? 'delivery' : origin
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
          heardOrigins(current, turn)))
  }
}

function slackEventEligible(turn: EndedChatTurn, limited: boolean, resumed: boolean) {
  return turn.turnAnsweredOthers ? resumed && turn.turnHasLocalSteer : limited || resumed
}

// A Slack event can give its own new chat a thread without writing a reply row.
// Runs posted into an existing thread have a separate result sender.
function answersSlackEvent(
  store: ChatTurnsDeps['store'],
  link: LinkedConversation['link'],
  run: AgentJournalMessageItem['automationRun'],
  byHand = false
) {
  if (
    link.bot?.kind !== 'bot' ||
    run?.trigger !== 'event' ||
    run.event?.source !== 'slack' ||
    run.automation.bot?.botId !== link.bot.botId
  ) {
    return false
  }
  const saved = store?.getAutomationRunsSnapshot?.().find((row) => row.id === run.runId)
  return (
    saved?.trigger === 'event' &&
    saved.resultsTo === 'thread' &&
    saved.chatSessionId === link.sessionId &&
    (!byHand || saved.status !== 'dispatch_failed') &&
    !saved.handledInTurn &&
    !saved.event?.threadOwner &&
    saved.event?.conversation?.source === 'slack' &&
    saved.event.conversation.externalId === link.externalId
  )
}

/** Reads and finishes a turn end: fills reply outbox rows or emits the legacy/report turn end. */
export async function settleReadTurnEnd(input: {
  end: ChatTurnEnd
  linked: LinkedConversation
  origin: 'delivery' | 'local'
  paneKey: string
  heard: boolean
  persistedAdopted: LinkedConversation['link']['adoptedTurn']
  mirrored: SlackMirrorTurn | null | undefined
  shownAsyncIds?: ReadonlySet<string>
  links: () => Promise<ConnectorWorkLink[]>
  emitEndedTurn: (input: {
    end: ChatTurnEnd
    turn: EndedChatTurn
    endFields: ReturnType<typeof resolveOriginTurnEnd>['endFields']
    words: string | null
    workLinks: ConnectorWorkLink[]
    mirrored: SlackMirrorTurn | null | undefined
    enqueueLocalTurnReply?: ChatTurnsDeps['enqueueLocalTurnReply']
  }) => Promise<void>
  deps: Pick<
    ChatTurnsDeps,
    'replyFill' | 'linkedFor' | 'promptsAudience' | 'enqueueLocalTurnReply' | 'mirrorTurn' | 'store'
  >
}): Promise<void> {
  const {
    end,
    linked,
    origin,
    paneKey,
    heard,
    persistedAdopted,
    mirrored,
    shownAsyncIds,
    links,
    emitEndedTurn,
    deps
  } = input
  const turn = await readTurnWithoutShown(end.news, shownAsyncIds)
  if (linked.link.source === 'lark') {
    end.ended.answers = stampedRequests(turn.stamps ?? [], linked.link)
  } else if (linked.link.source === 'telegram' && turn.stamps && turn.opener !== undefined) {
    end.ended.answers = stampedRequests(turn.stamps, linked.link)
  }
  const originEnd = resolveOriginTurnEnd({ turn, linked, origin, paneKey, ended: end.ended })
  const reportLink = originEnd.reported ? () => deps.linkedFor(paneKey)?.link : undefined
  const replied = await endRepliedTurn(
    end,
    turn,
    linked.link,
    links,
    deps.replyFill?.(),
    reportLink
  )
  if (replied === 'told') {
    return
  }
  const { link } = linked
  if (link.source === 'slack' && !originEnd.reported && end.current()) {
    const prior = heard ? undefined : turn.continuedMessages
    const limited =
      origin === 'delivery' &&
      end.news.outcome === 'failure' &&
      turn.failure?.kind === 'usageLimitReached'
    const body = (prior?.[0] ?? turn.opener)?.body
    if (body?.kind === 'message' && body.origin === 'automation-run') {
      if (
        slackEventEligible(turn, limited, prior?.length === 1) &&
        answersSlackEvent(deps.store, link, body.automationRun, turn.continuedByHand)
      ) {
        return endSlackSwitch(end, turn, {
          words: originEnd.words(replied),
          links: await links()
        })
      }
    } else if (prior && !turn.turnAnsweredOthers) {
      const posts = prior.map((item) => item.itemId).filter((id) => link.mirrorPosts?.[id])
      const mirror = posts.length && deps.mirrorTurn?.(end.news.sessionId, posts)
      if (mirror) {
        return endSlackSwitch(end, turn, { mirror, words: turnReply(link, turn) })
      }
    }
  }
  const words = originEnd.words(replied)
  if (!heard && originEnd.endFields.origin === 'local') {
    if (persistedAdopted && turn.opener?.itemId === persistedAdopted.itemId) {
      end.ended.turnId = persistedAdopted.at
      const adopted = endAdoptedTurn(end, deps.promptsAudience, turn)
      end.leave.settle()
      return adopted
    }
    return end.leave.settle()
  }
  const [workLinks] = await Promise.all([links(), end.workersChecked()])
  // Check both captured destination and live link synchronously right before emitting.
  if (!end.current() || !originEnd.matches(deps.linkedFor(paneKey) ?? undefined)) {
    return end.current() ? end.leave.settle() : undefined
  }
  // Owner words steered in and posted to the thread go before the answer.
  await emitEndedTurn({
    end,
    turn,
    endFields: originEnd.endFields,
    words,
    workLinks,
    mirrored,
    enqueueLocalTurnReply: deps.enqueueLocalTurnReply
  })
  end.leave.settle(mirrored ? 'held' : 'end')
}
