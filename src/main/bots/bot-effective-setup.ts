import type { Bot } from '#shared/bot-types'
import {
  botModelRelayPrimarySetup,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import type { BotModelRelayController } from './bot-model-relay-controller'

type RelayHost = { modelRelay?: Pick<BotModelRelayController, 'effectiveSetup'> } | null | undefined

/** The setup a bot currently runs on, falling back to its primary when relay is absent or not attached. */
export function resolveBotRelaySetup(
  host: RelayHost,
  bot: Bot
): { setup: RelaySlotSetup; activeSlot: RelaySlot } {
  const resolved = host?.modelRelay?.effectiveSetup(bot)
  if (resolved) {
    return resolved
  }
  return { setup: botModelRelayPrimarySetup(bot), activeSlot: 1 }
}

/** The bot as a new chat, automation or connector run should see it (effective agent and launch). */
export function botWithEffectiveSetup(host: RelayHost, bot: Bot): Bot {
  const { setup } = resolveBotRelaySetup(host, bot)
  if (
    setup.agent === bot.agent &&
    setup.launch?.model === bot.launch?.model &&
    JSON.stringify(setup.launch?.options ?? {}) === JSON.stringify(bot.launch?.options ?? {})
  ) {
    return bot
  }
  const next: Bot = { ...bot, agent: setup.agent }
  if (setup.launch) {
    next.launch = setup.launch
  } else {
    delete next.launch
  }
  return next
}
