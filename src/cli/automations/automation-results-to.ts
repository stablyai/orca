// Where a bot automation's result goes, in words, as `automations create` and `show` print it.

import type { AutomationBotTarget } from '../../shared/automations/automation-definition'
import { botResultsPlace } from '../../shared/automation-bot-target'
import { showsRunChat } from '../../shared/automations/bot-automation-target-edit'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ResultsTarget = Pick<
  AutomationBotTarget,
  'runsIn' | 'chat' | 'resultsTo' | 'showRunChat' | 'home'
>
type ResultsPlace = Extract<AutomationBotTarget['resultsTo'], object>

/** A channel by its #name where Orca saved one, else by its id. */
function channelName(place: ResultsPlace): string {
  const name = botResultsPlace(place)
  return name.startsWith('#') ? name : `channel ${name}`
}

function placeText(place: ResultsPlace | 'owner'): string {
  if (place === 'owner') {
    return botResultsPlace(place)
  }
  return 'channel' in place
    ? `${channelName(place)} (a new top-level post)`
    : `Linear issue ${botResultsPlace(place)} (a comment)`
}

/** The Home Chat its "chat" runs and results use: a teammate's when Orca saved one for them. */
function homeChat(target: ResultsTarget): string {
  return target.home ? 'the Home Chat of the teammate it is for' : "the bot's Chat"
}

/** What a closed chat changes: Orca runs one it chose in the Home Chat, where a named place still
 *  gets its post; a chat a person chose fails the run, so nothing posts. */
function closedChatText(
  chat: NonNullable<AutomationBotTarget['chat']>,
  named: string,
  posts: boolean,
  home: string
): string {
  if (!chat.homeIfGone) {
    return `; if ${named} is closed, the run fails${posts ? ' and nothing is posted' : ''}`
  }
  return posts
    ? `; if ${named} is closed, ${home}, and the post still goes out`
    : `; if ${named} is closed, ${home}`
}

/** `results to: ...`: a wait made answering a conversation answers there, and a named place gets a copy. */
export function formatAutomationResultsTo(
  target: ResultsTarget,
  caller: string | undefined = readInjectedAgentSessionId()
): string {
  const { resultsTo, chat } = target
  const inChat = target.runsIn === 'chat' ? chat : undefined
  const thisChat = inChat?.sessionId === caller ? 'this chat' : 'that chat'
  const posts = typeof resultsTo === 'object' || resultsTo === 'owner'
  const home = homeChat(target)
  if (inChat?.toConversation) {
    const copy = posts ? `, and a copy to ${placeText(resultsTo)}` : ''
    return `results to: the conversation ${thisChat} is replying in${copy}${closedChatText(inChat, thisChat, posts, home)}`
  }
  if (posts) {
    // Its chat only matters when it can close: a chat-run's post needs that chat open.
    const closed = inChat && !inChat.homeIfGone ? closedChatText(inChat, thisChat, true, home) : ''
    return `results to: ${placeText(resultsTo)}${closed}`
  }
  if (resultsTo === 'thread') {
    return "results to: each event's thread, pull request or issue (a reply); its run's conversation when the event has none"
  }
  if (showsRunChat(target)) {
    return 'results to: a new chat each run, listed under the bot'
  }
  if (resultsTo === 'none') {
    const closed = inChat ? closedChatText(inChat, thisChat, false, home) : ''
    return `results to: none (it stays in the run's conversation)${closed}`
  }
  if (!inChat) {
    return `results to: ${home}`
  }
  return thisChat === 'this chat'
    ? `results to: this chat${closedChatText(inChat, 'this chat', false, home)}`
    : `results to: the chat it runs in${closedChatText(inChat, 'it', false, home)}`
}
