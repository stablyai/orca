// A model or option picked in one of a bot's own conversations belongs to that bot, not to the owner's chats.
import { codexSpeedOrder } from '../../native-chat/agent-session-wire/options/codex-speed-order'
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { botLaunchWithPicks } from '../../../shared/bots/chats/bot-launch'
import type { NativeChatSessionOptionSettingsMutation } from '../../../shared/native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotController } from '../core/bot-controller'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import { botOfSession } from './bot-session-tabs'

/**
 * Keeps picks made in a bot's conversation from becoming the owner's default for every new chat.
 * Only the owner's Home Chat sets the bot's own model and options; a pick in any other chat stays
 * there. True when the picks belonged to a bot, whether or not its launch changed; false leaves
 * them to the owner's chat defaults.
 */
export async function keepSessionPicksOnBot(
  bots: Pick<BotController, 'enabled' | 'list' | 'update'>,
  mutation: NativeChatSessionOptionSettingsMutation,
  host: StructuredAgentSessionHost | null = getStructuredAgentSessionHost()
): Promise<boolean> {
  if (mutation.type !== 'apply-picks' || !mutation.sessionId || !bots.enabled()) {
    return false
  }
  const bot = botOfSession(bots, mutation.sessionId, host)
  if (!bot) {
    return false
  }
  // A conversation in the bot's home on another agent still is not the owner's chat to remember.
  if (bot.agent !== mutation.agent) {
    return true
  }
  if (!host || botHomeOfSession(bot, mutation.sessionId, botHomeRootOf(host)) !== 'owner') {
    return true
  }
  const edits = mutation.picks.map((pick) =>
    bot.agent === 'codex' && pick.optionId === 'fastMode'
      ? { ...pick, optionId: 'serviceTier', value: pick.value ? 'fast' : 'default' }
      : pick
  )
  const order = codexSpeedOrder(bots, { ...mutation, picks: edits }, bot.id)
  const apply = (current: typeof bot, picks = edits) =>
    botLaunchWithPicks(current.agent, current.launch, picks, mutation.explicitSpeed)
  if (order ? order.stale() && edits.length === 1 : sameLaunch(apply(bot), bot.launch)) {
    return true
  }
  try {
    // An earlier write may still be pending, even when this pick matches the current launch.
    const saved = await bots.update(bot.id, (current) => {
      if (current.agent !== mutation.agent) {
        return null
      }
      const picks = order?.stale() ? edits.filter((pick) => pick.optionId !== 'serviceTier') : edits
      if (!picks.length) {
        return null
      }
      const launch = apply(current, picks)
      return sameLaunch(launch, current.launch) ? null : { launch: launch ?? null }
    })
    if (
      order &&
      saved.agent === mutation.agent &&
      // An inherited model can't keep a native Fast id, but its accepted edit supersedes older ones.
      (!saved.launch?.model ||
        (saved.launch.model === order.pick.modelId &&
          saved.launch.options?.[order.pick.optionId] === String(order.pick.value)))
    ) {
      order.remember()
    }
  } catch (error) {
    console.warn("[bots] could not keep a chat's model pick on its bot", error)
  }
  return true
}

function sameLaunch(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}
