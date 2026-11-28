// An automation a bot's turn makes, with no events, while it answers a Slack thread answers under
// that thread: the person asked there, so its result belongs there, never as a new post beside it in
// the same channel. Decided once its places are refs, on create and on every edit of its target.
import type {
  AutomationBotTarget,
  AutomationOriginThread
} from '../../shared/automation-bot-target'
import { originThreadText } from '../../shared/automations/automation-results-place'
import { isRefOf } from '../../shared/connector-place-names'
import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'

/** Whether results name the thread's own channel: the ref the host saved (slack:T0123:C0123) has
 *  the thread's workspace and channel. A place with no ref names no workspace, so it never does. */
export function namesThreadChannel(
  place: { channel: string; ref?: string },
  thread: AutomationOriginThread
): boolean {
  const origin = thread.source === 'slack' ? slackPlaceOf(thread.externalId) : null
  if (!origin || !place.ref || !isRefOf('slack', place.ref)) {
    return false
  }
  const [, teamId, channelId] = place.ref.split(':')
  return teamId === origin.teamId && channelId === origin.channelId
}

/** Results the caller sent somewhere else by name: they go there, not to the thread. A channel
 *  counts as the thread's own only by a ref this host resolved or saved (trustedRef). */
function sentElsewhere(
  target: AutomationBotTarget,
  thread: AutomationOriginThread,
  trustedRef: boolean
): boolean {
  const { resultsTo } = target
  if (resultsTo === 'none') {
    return true
  }
  if (typeof resultsTo === 'object') {
    return 'linearIssue' in resultsTo || !trustedRef || !namesThreadChannel(resultsTo, thread)
  }
  return resultsTo === 'chat' && otherChat(target, thread)
}

/** It runs in one of the bot's chats the caller chose by id, other than the thread's. */
function otherChat(target: AutomationBotTarget, thread: AutomationOriginThread): boolean {
  return (
    target.runsIn === 'chat' &&
    target.chat !== undefined &&
    target.chat.sessionId !== thread.sessionId
  )
}

/** It continues the thread's own chat and answers the thread there. */
function answersInThreadChat(target: AutomationBotTarget, thread: AutomationOriginThread): boolean {
  return (
    target.runsIn === 'chat' &&
    target.chat?.sessionId === thread.sessionId &&
    target.chat.toConversation === true
  )
}

/** The same target without the thread answer its chat would give. */
function withoutThreadAnswer(target: AutomationBotTarget): AutomationBotTarget {
  if (!target.chat?.toConversation) {
    return target
  }
  const { toConversation: _dropped, ...chat } = target.chat
  return { ...target, chat }
}

export type OriginRouteOptions = {
  hasEvents: boolean
  /** A wait; with events it keeps the thread answer main gives a wait made in a thread. */
  once: boolean
  /** Its channel ref is one this host resolved or saved, not one the caller supplied. */
  trustedRef: boolean
}

/**
 * Where an automation made answering a Slack thread runs and answers. With no events, and unless its
 * results go to another place by name, it runs in the chat that made it, whose answer is the
 * thread's reply and where `bot reply` posts mid-run. Results named elsewhere go only there; one
 * that can't run in that chat (its own agent, or another chat chosen by id) keeps its results in
 * Orca rather than post beside the thread. Once events start it, it is left as main would make it.
 */
export function routeToOriginThread(
  target: AutomationBotTarget,
  { hasEvents, once, trustedRef }: OriginRouteOptions
): AutomationBotTarget {
  const thread = target.originThread
  if (!thread) {
    return target
  }
  if (hasEvents) {
    return once ? target : withoutThreadAnswer(target)
  }
  if (sentElsewhere(target, thread, trustedRef)) {
    return answersInThreadChat(target, thread) ? withoutThreadAnswer(target) : target
  }
  if (target.agentSetup || otherChat(target, thread)) {
    return { ...withoutThreadAnswer(target), resultsTo: 'chat' }
  }
  return {
    ...target,
    runsIn: 'chat',
    chat: {
      sessionId: thread.sessionId,
      ...(target.chat?.sessionId === thread.sessionId && target.chat.title
        ? { title: target.chat.title }
        : {}),
      homeIfGone: true,
      toConversation: true
    },
    resultsTo: 'chat'
  }
}

/** Which of its flags the caller gave: only those can have been overridden. */
export type GivenFlags = { runsIn: boolean; resultsTo: boolean }

/**
 * The create or edit output's note when the thread changed a choice the caller gave; null
 * otherwise. It compares what was asked with what was saved, so a place saved as asked (a Linear
 * issue, another channel, an event's thread) never reads as overridden.
 */
export function originThreadNote(
  asked: AutomationBotTarget,
  saved: AutomationBotTarget | undefined,
  given: GivenFlags
): string | null {
  const thread = saved?.originThread
  if (!thread) {
    return null
  }
  const where = originThreadText(thread)
  const askedPlace = typeof asked.resultsTo === 'object' || asked.resultsTo === 'thread'
  const placeOverridden = given.resultsTo && askedPlace && saved.resultsTo === 'chat'
  if (!answersInThreadChat(saved, thread)) {
    // It can't answer there; say so when results asked for the thread or its channel.
    return placeOverridden && (saved.agentSetup || otherChat(saved, thread))
      ? `Made while answering ${where}, but it ${saved.agentSetup ? 'runs on another agent' : 'runs in another chat'}, so its results stay in Orca instead of replying in that thread. To answer there, leave out ${saved.agentSetup ? '--agent' : '--runs-in'}.`
      : null
  }
  const runsInChanged =
    asked.runsIn !== saved.runsIn || asked.chat?.sessionId !== saved.chat?.sessionId
  const namedChannel = placeOverridden && typeof asked.resultsTo === 'object'
  const flags = [
    ...(given.runsIn && runsInChanged ? ['--runs-in'] : []),
    ...(namedChannel ? ['--results-to'] : [])
  ]
  if (flags.length === 0) {
    return null
  }
  const why = namedChannel ? " (--results-to named this thread's own channel)" : ''
  return `Made while answering ${where}, so it runs in this chat and replies there: this overrode ${flags.join(' and ')}${why}. To post in a different channel instead, name that channel with --results-to channel:<channel>.`
}
