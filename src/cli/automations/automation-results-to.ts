// Where a bot automation's result goes, in words, as `automations create` and `show` print it.

import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import { botResultsPlace } from '../../shared/automation-bot-target'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ResultsTarget = Pick<AutomationBotTarget, 'runsIn' | 'chat' | 'resultsTo'>
type ResultsPlace = Extract<AutomationBotTarget['resultsTo'], object>

/** A channel by its #name where Orca saved one, else by its id. */
function channelName(place: ResultsPlace): string {
  const name = botResultsPlace(place)
  return name.startsWith('#') ? name : `channel ${name}`
}

function placeText(place: ResultsPlace): string {
  return 'channel' in place
    ? `${channelName(place)} (a new top-level post)`
    : `Linear issue ${botResultsPlace(place)} (a comment)`
}

function chatText(target: ResultsTarget, caller: string | undefined): string {
  if (target.runsIn !== 'chat' || !target.chat) {
    return "the bot's Chat"
  }
  return target.chat.sessionId === caller ? 'this chat' : 'the chat it runs in'
}

/** `results to: ...`: a wait made answering a thread answers there, and a named place gets a copy. */
export function formatAutomationResultsTo(
  target: ResultsTarget,
  caller: string | undefined = readInjectedAgentSessionId()
): string {
  const { resultsTo } = target
  if (target.runsIn === 'chat' && target.chat?.toConversation) {
    const chat = target.chat.sessionId === caller ? 'this chat' : 'its chat'
    const copy = typeof resultsTo === 'object' ? `, and a copy to ${placeText(resultsTo)}` : ''
    return `results to: the thread ${chat} is replying in${copy}`
  }
  if (typeof resultsTo === 'object') {
    return `results to: ${placeText(resultsTo)}`
  }
  if (resultsTo === 'thread') {
    return "results to: each event's thread, pull request or issue (a reply)"
  }
  if (resultsTo === 'none') {
    return "results to: nowhere else (it stays in the run's conversation)"
  }
  return `results to: ${chatText(target, caller)}`
}

/** Said when a wait made while replying in a thread posts a new top-level channel message instead.
 *  The host reports the thread only after the save, which it never changes. */
export function threadMissWarning(
  automation: Automation,
  callerAnswersThread: boolean
): string | null {
  const target = automation.bot
  if (
    !callerAnswersThread ||
    !automation.once ||
    !target ||
    target.chat?.toConversation ||
    typeof target.resultsTo !== 'object' ||
    !('channel' in target.resultsTo)
  ) {
    return null
  }
  return `Warning: this posts a new top-level message in ${channelName(target.resultsTo)}, not a reply in the thread you're replying in. To answer in the thread, remove it (orca automations remove ${automation.id}) and create it again without --runs-in and --results-to.`
}
