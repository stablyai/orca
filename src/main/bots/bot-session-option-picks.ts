// A model or option picked in one of a bot's own conversations belongs to that bot, not to the owner's chats.
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botLaunchWithPicks } from '../../shared/bots/bot-launch'
import type { NativeChatSessionOptionSettingsMutation } from '../../shared/native-chat/input/native-chat-session-options'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botOfSession } from './bot-session-tabs'

/**
 * Keeps picks made in a bot's conversation (its Chat, a look-around, an automation run) as that
 * bot's model and options, so they never become the owner's default for every new chat; its group
 * seats follow. A pick in a group seat stays with that room. True when the picks belonged to a bot,
 * whether or not its launch changed; false leaves them to the owner's chat defaults.
 */
export async function keepSessionPicksOnBot(
  runtime: OrcaRuntimeService,
  mutation: NativeChatSessionOptionSettingsMutation
): Promise<boolean> {
  const { bots } = runtime
  if (mutation.type !== 'apply-picks' || !mutation.sessionId || !bots.enabled()) {
    return false
  }
  const bot = botOfSession(bots, mutation.sessionId)
  if (!bot) {
    return false
  }
  // A conversation in the bot's home on another agent still is not the owner's chat to remember.
  if (bot.agent !== mutation.agent || isBotGroupMemberSession(mutation.sessionId)) {
    return true
  }
  if (sameLaunch(botLaunchWithPicks(bot.agent, bot.launch, mutation.picks), bot.launch)) {
    return true
  }
  // Loaded before the save, so this bot's syncs queue in the order its launch was saved.
  const { syncBotGroupSeatLaunch } = await import('./bot-launch-sync')
  const saved: { previous?: Pick<Bot, 'agent' | 'launch'> } = {}
  const next = await bots
    .update(bot.id, (current) => {
      if (current.agent !== mutation.agent) {
        return {}
      }
      saved.previous = { agent: current.agent, launch: current.launch }
      return { launch: botLaunchWithPicks(current.agent, current.launch, mutation.picks) ?? null }
    })
    .catch((error: unknown) => {
      console.warn("[bots] could not keep a chat's model pick on its bot", error)
      return null
    })
  if (next && saved.previous) {
    await syncBotGroupSeatLaunch(runtime, bot.id, next, saved.previous, { at: Date.now() })
  }
  return true
}

function sameLaunch(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}
