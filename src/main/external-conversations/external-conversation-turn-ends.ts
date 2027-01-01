import type { SlackNotice } from './external-conversation-reply-recovery'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { answersThroughOutbox } from '../../shared/agent-session/journal/journal-connector-reply'
// The ends of chat turns their conversation didn't ask for: one adopted for its prompt tells how it
// went and never what it said; an Orca-typed turn of a chat posting to Slack posts its reply too.
import type { BotAgent } from '#shared/bot-types'
import type { ChatNews } from './external-conversation-chat'
import type { ConversationEvent } from './external-conversation-events'
import { connectorFailure } from './external-conversation-failure'
import type { SlackMirrorTurn } from './slack-mirror'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type {
  ConversationReplyFill,
  EndedTurnReplies,
  FilledTurn
} from './external-conversation-reply-fill'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import { BOT_QUIET_MARKER } from '../../shared/bot-quiet-result'
import { connectorReplyWords } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { isSlackDirectMessage } from '../../shared/connectors/slack-direct-message'
import type { TurnLeave } from './external-conversation-thread-leaves'
export type { SlackMirrorTurn } from './slack-mirror'

export type ChatTurnEnd = {
  sameThread?: (mirror: boolean) => boolean
  slackNotice?: SlackNotice
  ended: Omit<Extract<ConversationEvent, { kind: 'turn-ended' }>, 'origin'>
  news: Extract<ChatNews, { kind: 'turn-ended' }>
  agent: BotAgent
  emit: (event: ConversationEvent) => void
  /** Whom the turn acts for, once its journal is read. */
  turnFor: (turn: EndedChatTurn) => Pick<ChatTurnEnd['ended'], 'turnFor'>
  /** The turn's workers are read, so its end never reads done while they run. */
  workersChecked: () => Promise<unknown>
  /** False once the seam is gone, so the end reaches no one. */
  current: () => boolean
  /** A leave of its thread made in this turn, confirmed once as the turn ends. */
  leave: TurnLeave
}

/** An adopted turn's end: how it went, never what it said or the links its work opened. A success
 *  reads only whom it acts for (by index); without that read it proves nothing. `read`: the turn
 *  already read in full. */
export function endAdoptedTurn(
  end: ChatTurnEnd,
  promptsAudience: () => boolean,
  read?: EndedChatTurn
): Promise<void> {
  const failed = end.news.outcome === 'failure'
  const reading: Promise<EndedChatTurn> = read
    ? Promise.resolve(read)
    : failed
      ? end.news.readTurn()
      : (end.news.readAttribution?.() ?? Promise.resolve({}))
  return reading.then(async (turn) => {
    if (!end.current()) {
      return
    }
    await end.workersChecked()
    if (!end.current() || !promptsAudience()) {
      return
    }
    end.emit({
      ...end.ended,
      ...end.turnFor(turn),
      origin: 'local',
      adopted: true,
      ...(failed ? { failure: connectorFailure(turn.failure, end.agent, end.news.sessionId) } : {})
    })
  })
}

export function turnWithoutShownQuestion(
  turn: EndedChatTurn,
  shownIds: ReadonlySet<string> | undefined
): EndedChatTurn {
  const stripped = shownIds?.size ? turn.withoutAsyncQuestions?.(shownIds) : null
  return stripped ? { ...turn, ...stripped, promptShown: true } : turn
}

export type ShownAsyncIds = ReadonlySet<string> | Promise<ReadonlySet<string>>

export async function readTurnWithoutShown(
  news: Extract<ChatNews, { kind: 'turn-ended' }>,
  shownIds: ShownAsyncIds | undefined
): Promise<EndedChatTurn> {
  const [turn, shown] = await Promise.all([news.readTurn(), shownIds])
  return turnWithoutShownQuestion(turn, shown)
}

// No outbox row owns these turns. On quit, tell the failure before Slack's watcher detaches.
export async function endSlackSwitch(
  end: ChatTurnEnd,
  turn: EndedChatTurn,
  reply: { mirror?: SlackMirrorTurn; words?: string | null; links?: ConnectorWorkLink[] }
) {
  await end.workersChecked()
  const { mirror, links } = reply
  // A private steer during an event's Continue leaves only the original limit safe to tell.
  const mixed = !mirror && turn.turnAnsweredOthers
  const { failure } = turnFailure(end, turn)
  const cut = !mixed && failure?.category === 'usage_limit' && turn.turnItemId
  let delayed = Boolean(turn.continuedMessages)
  let told = false
  const finish = (notice?: Awaited<ReturnType<SlackNotice>>) => {
    if (told || !end.current()) {
      return
    }
    told = true
    if (notice === 'moved' || (delayed && end.sameThread?.(Boolean(mirror)) === false)) {
      return end.leave.settle()
    }
    const share = !mixed && typeof notice !== 'number'
    const words = failure
      ? reply.words
      : end.news.outcome === 'success' &&
        connectorReplyWords(turn.turnBotProse ?? '', { bot: true })
    const event = {
      ...end.ended,
      ...end.turnFor(turn),
      ...(share && words ? { lastAssistantMessage: words } : {}),
      ...(share && links?.length ? { links } : {}),
      ...(mixed
        ? {
            stopReason: 'failure' as const,
            failure: connectorFailure({ kind: 'usageLimitReached' }, end.agent)
          }
        : typeof notice === 'number'
          ? replyEndState(failure, true, notice)
          : { failure })
    }
    if (mirror) {
      mirror.release({ ...event, origin: 'local', mirror: true })
    } else {
      end.emit({ ...event, origin: 'delivery' })
    }
    end.leave.settle(mirror ? 'held' : 'end')
  }
  if (cut && end.slackNotice && end.current()) {
    return end
      .slackNotice(end.news.sessionId, cut, {
        onQuit: finish,
        onHeld: () => {
          delayed = true
        }
      })
      .then(finish, () => finish())
  }
  finish()
}

/** Its reply posts after the owner's words: held while their post failed, until Retry or Dismiss,
 *  across a restart too. A quiet result still ends the turn, with no words. */
export function endMirroredTurn(
  end: ChatTurnEnd,
  mirrored: SlackMirrorTurn,
  link: ExternalConversationLink,
  shownAsyncIds?: ShownAsyncIds
): Promise<void> {
  return readTurnWithoutShown(end.news, shownAsyncIds).then(async (read) => {
    if (!end.current()) {
      return
    }
    if (end.news.outcome === 'failure' && read.failure?.kind === 'usageLimitReached') {
      return endSlackSwitch(end, read, { mirror: mirrored, words: turnReply(link, read) })
    }
    await end.workersChecked()
    if (!end.current()) {
      return
    }
    const message = turnReply(link, read)
    mirrored.release({
      ...end.ended,
      ...end.turnFor(read),
      origin: 'local',
      mirror: true,
      ...(message ? { lastAssistantMessage: message } : {}),
      ...(end.news.outcome === 'failure'
        ? { failure: connectorFailure(read.failure, end.agent, end.news.sessionId) }
        : {})
    })
    // Its line posts on its own once its end is let go and taken, kept owed until it posts.
    end.leave.settle('held')
  })
}

// The turn as its conversation knows it (its turn-started `at`), and its length by the machine's
// clock, when its start was seen and the clock ran forward.
function turnTimesOf(ended: ChatTurnEnd['ended']): { tookMs?: number; turnStartedAt?: number } {
  if (ended.turnId === null) {
    return {}
  }
  return {
    turnStartedAt: ended.turnId,
    ...(ended.at > ended.turnId ? { tookMs: ended.at - ended.turnId } : {})
  }
}

export type ChatTurnReplies = {
  slackNotice?: SlackNotice
  /** Fills the reply outbox rows an ended turn answered. */
  replyFill?: () => ConversationReplyFill | null
}

/** The first call reads; every later one gets that same read. */
export function readOnce<T>(read: () => Promise<T>): () => Promise<T> {
  let reading: Promise<T> | null = null
  return () => (reading ??= read())
}

/** How a replied turn's end went: `told` once the outbox covers the conversation (or the end reaches
 *  no one); else the legacy turn end tells it, `not-covered` when no outbox row of it can post the
 *  answer too, `unsafe` when one may (its fill threw, or the turn's row is unknown), so recovery
 *  posts it. */
export type RepliedTurnEnd = 'told' | 'not-covered' | 'unsafe'

export function replyEndState(
  failure: EndedTurnReplies['failure'],
  paused: boolean,
  notice: Awaited<ReturnType<SlackNotice>>
) {
  if (typeof notice === 'string') {
    return { stopReason: null }
  }
  if (failure && paused && typeof notice === 'number') {
    return {
      paused: true as const,
      resumes: true as const,
      failure: {
        ...failure,
        category: 'usage_limit' as const,
        usageLimit: { ...failure.usageLimit, resetsAt: notice }
      }
    }
  }
  return { ...(paused ? { paused: true as const } : {}), ...(failure ? { failure } : {}) }
}

async function replyNotice(
  end: ChatTurnEnd,
  limitTurnId: string | undefined,
  link: ExternalConversationLink,
  { failure }: ReturnType<typeof turnFailure>,
  filled: FilledTurn,
  reportUsageLimit = false
) {
  const limit = getStructuredAgentSessionHost()?.usageLimitContinue
  const notice = await (
    link.source === 'slack' && limitTurnId && limit && end.slackNotice
      ? end.slackNotice(end.news.sessionId, limitTurnId)
      : filled.resumesAt?.()
  )?.catch(() => undefined)
  // A worker report has no outbox row to deliver a terminal failure.
  if (reportUsageLimit && notice === 'unavailable') {
    return { failure }
  }
  return replyEndState(failure, filled.paused, notice)
}

/**
 * A turn that answered requests admitted through the reply outbox: their rows are filled, and a
 * conversation they cover hears the turn's state only. A usage-limit-cut
 * report turn reuses the same pause check and state-only emit with no outbox rows.
 */
export async function endRepliedTurn(
  end: ChatTurnEnd,
  turn: EndedChatTurn,
  link: ExternalConversationLink,
  links: () => Promise<ConnectorWorkLink[]>,
  fill: ConversationReplyFill | null | undefined,
  reportCurrentLink?: () => ExternalConversationLink | undefined
): Promise<RepliedTurnEnd> {
  // A reset meanwhile: the end reaches no one, either way.
  if (!end.current()) {
    return 'told'
  }
  const failure = turnFailure(end, turn)
  const limitFailure =
    failure.failure?.category === 'usage_limit' ||
    (failure.failure &&
      turn.opener?.body.kind === 'message' &&
      turn.opener.body.connectorClaim?.cutKind === 'usage_limit')
  const reportUsageLimit =
    !turn.stamps?.length &&
    Boolean(reportCurrentLink) &&
    answersThroughOutbox(link.source) &&
    limitFailure
  if (!fill || (!turn.stamps?.length && !reportUsageLimit)) {
    return 'not-covered'
  }
  if (!turn.turnItemId) {
    return reportUsageLimit ? 'not-covered' : 'unsafe'
  }
  let threw = false
  const stamps = turn.stamps ?? []
  const rawProse = (link.bot ? turn.turnBotProse : turn.turnProse) ?? ''
  const prose = turn.promptShown && link.bot && !rawProse.trim() ? BOT_QUIET_MARKER : rawProse
  const filled = await fill({
    sessionId: end.news.sessionId,
    turnItemId: turn.turnItemId,
    stamps,
    ...(reportUsageLimit ? { reportUsageLimit: true as const } : {}),
    ...(turn.opener ? { openerItemId: turn.opener.itemId } : {}),
    outcome: end.news.outcome,
    ...(turn.steered ? { steered: true as const } : {}),
    prose,
    ...(link.bot && turn.turnProse ? { earlierProse: turn.turnProse } : {}),
    ...(turn.promptShown ? { promptShown: true as const } : {}),
    toolsRan: turn.turnToolsRan === true,
    postsUntil: end.ended.at,
    // A leave line owed at this end would post before a retry's answer: no retry then.
    ...(end.leave.owed ? { left: true as const } : { live: true as const }),
    ...(turn.turnAnsweredOthers ? {} : retryAskerOf(turn.opener?.body, stamps)),
    ...(turn.supersededEmpty?.size ? { supersededEmpty: turn.supersededEmpty } : {}),
    ...(turn.nonLiveMessageIds?.size ? { nonLiveMessageIds: turn.nonLiveMessageIds } : {}),
    ...(turn.startedMessageIds?.size ? { startedMessageIds: turn.startedMessageIds } : {}),
    bot: Boolean(link.bot),
    links: link.bot && !reportUsageLimit ? await links() : [],
    ...turnTimesOf(end.ended),
    ...failure
  }).catch((error: unknown): FilledTurn => {
    console.warn('[connector] could not fill reply outbox rows', error)
    threw = true
    return { covered: new Set<string>(), paused: false }
  })
  // A turn whose stamps name this conversation answers it through the outbox only, even when its
  // rows were already sent and gone or the fill failed (recovery drains what is left): never also as
  // a full end.
  const { covered } = filled
  const outboxed =
    reportUsageLimit ||
    covered.has(link.externalId) ||
    (answersThroughOutbox(link.source) && stampsName(turn, link))
  if (!end.current()) {
    return 'told'
  }
  if (!outboxed) {
    return threw ? 'unsafe' : 'not-covered'
  }
  const limitTurnId = limitFailure ? turn.turnItemId : undefined
  const state = await replyNotice(end, limitTurnId, link, failure, filled, reportUsageLimit)
  await end.workersChecked()
  const liveLink = reportCurrentLink?.()
  if (
    end.current() &&
    (!reportUsageLimit ||
      (liveLink !== undefined &&
        liveLink.bot?.kind !== 'bot-chat' &&
        liveLink.source === link.source &&
        liveLink.externalId === link.externalId))
  ) {
    // The cloud keeps the thread's failure from whichever of this and the reply lands last.
    // Paused with a time the app shows: the thread says when it picks the work up.
    end.emit({
      ...end.ended,
      ...end.turnFor(turn),
      stateOnly: true,
      ...state
    })
    end.leave.settle('end')
    return 'told'
  }
  end.leave.settle()
  return 'told'
}

/** With reply filling installed, a matching stamp covers the answer even after its row was sent.
 * An uncovered legacy turn end can use the owner DM fallback. */
export function legacyTurnWords(
  turn: EndedChatTurn,
  link: ExternalConversationLink,
  replied: Exclude<RepliedTurnEnd, 'told'>,
  reply: string | undefined
): string | null {
  const message = turn.lastAssistantMessage
  const words =
    replied === 'not-covered' && message && ownerDmAnswer(link, turn)
      ? connectorReplyWords(message, { bot: Boolean(link.bot) })
      : null
  return words ?? reply ?? null
}

/** A failed turn's reason, as its end carries it. */
export function turnFailure(
  end: ChatTurnEnd,
  turn: EndedChatTurn
): { failure?: ReturnType<typeof connectorFailure> } {
  return end.news.outcome === 'failure'
    ? { failure: connectorFailure(turn.failure, end.agent, end.news.sessionId) }
    : {}
}

/** Whether the turn's journal stamps prove it answered this conversation (for its owner only). */
function stampsName(
  turn: EndedChatTurn,
  link: ExternalConversationLink,
  ownerOnly = false
): boolean {
  return Boolean(
    turn.stamps?.some(
      (stamp) =>
        stamp.conversation.source === link.source &&
        stamp.conversation.externalId === link.externalId &&
        (!ownerOnly || stamp.ownerAsked)
    )
  )
}

/** The legacy delivery records the owner on its opener even when no outbox stamp was written. */
function ownerDmAnswer(link: ExternalConversationLink, turn: EndedChatTurn): boolean {
  if (!isSlackDirectMessage(link)) {
    return false
  }
  const opener = turn.opener?.body
  return (
    stampsName(turn, link, true) ||
    (opener?.kind === 'message' &&
      opener.origin === 'connector' &&
      opener.asker?.role === 'owner' &&
      opener.connectorConversation?.source === link.source &&
      opener.connectorConversation.externalId === link.externalId)
  )
}

/** The words a turn's end carries: a bot's quiet marker carries none, however many turns it ended. */
export function turnReply(link: ExternalConversationLink, turn: EndedChatTurn): string | undefined {
  if (!link.bot) {
    return turn.lastAssistantMessage
  }
  const message = turn.turnBotProse || turn.lastAssistantMessage
  return message ? (connectorReplyWords(message, { bot: true }) ?? undefined) : undefined
}

/** How a retry of the turn is asked, only when one request opened it (or a continuation of one cut
 *  request) and the turn answered no other. A turn that answered several requests gets no retry. */
export function retryAskerOf(
  body: AgentJournalItemBody | undefined,
  stamps: readonly { account: string; deliveryId: string; carried?: readonly string[] }[]
): Pick<EndedTurnReplies, 'askedBy'> {
  const opener = body?.kind === 'message' ? body : undefined
  const claimed = opener?.connectorClaim?.origin
  const one = opener?.connectorDelivery ?? claimed?.[0]
  if (
    !opener ||
    !one ||
    // A carried delivery is another request folded into this one: no single request then.
    one.carried?.length ||
    !stamps.every(
      (stamp) =>
        stamp.account === one.account &&
        stamp.deliveryId === one.deliveryId &&
        !stamp.carried?.length
    )
  ) {
    return {}
  }
  // Orca's own ask, like its continuations: no person's name on it, so the chat never shows it as
  // theirs, and it acts for someone Orca can't name, never the owner.
  const { connectorConversation } = opener
  return {
    askedBy: { origin: 'connector', ...(connectorConversation ? { connectorConversation } : {}) }
  }
}
