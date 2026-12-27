import type { Bot } from '../../../../../shared/bot-types'
import type { ConnectorTelegramBotStatus } from '../../../../../shared/connector-bot-telegram-contract'
import { createConnectorSetupMount } from '../connectors/connector-setup-mount'
import type { TelegramSetupStep } from './telegram-setup-step'

export const telegramSetup = createConnectorSetupMount<{
  replaceTelegramBotId?: string
  initialStep?: TelegramSetupStep
}>()

/** Opens setup at the app root: Reconnect's link card goes away once the new bot pairs. */
export const openTelegramSetup = (bot: Bot, replaceTelegramBotId?: string): number =>
  telegramSetup.open(bot, replaceTelegramBotId ? { replaceTelegramBotId } : {})

/** Finish setup for a bot connected by token: straight to its pair code. */
export const openTelegramClaim = (
  bot: Bot,
  claim: { bot: ConnectorTelegramBotStatus; code: string }
): number => telegramSetup.open(bot, { initialStep: { kind: 'claim', ...claim, error: null } })

export const useTelegramSetupRequest = telegramSetup.useRequest
