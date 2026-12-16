// Each host's local Telegram bots, read on demand and shared across connector surfaces.
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramState
} from '../../../shared/connector-bot-telegram-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botTelegramCalls } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotTelegramView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; telegram: ConnectorTelegramState }
  | { status: 'failed'; error: string }

async function askTelegram(hostId: ExecutionHostId): Promise<BotTelegramView> {
  try {
    const result = await botTelegramCalls(hostId).state()
    return result.ok
      ? { status: 'ready', telegram: result.value }
      : result.error === BOT_TELEGRAM_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

const telegram = createConnectorHostState<BotTelegramView>({
  loading: { status: 'loading' },
  ask: askTelegram,
  shape: (cur) =>
    cur.status !== 'ready'
      ? null
      : JSON.stringify(
          cur.telegram.bots.map((b) => [
            b.telegramBotId,
            b.botUsername,
            b.pollState,
            b.canReadAllGroupMessages,
            b.hasTopicsEnabled,
            b.hasTopicSidebar,
            b.ownerTelegramUserId
          ])
        ),
  returnUrl: () => null,
  // A failed read tries again too, so the card recovers once the host answers; off hosts are skipped.
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotTelegram = telegram.read
export const refreshBotTelegram = telegram.refresh
export const subscribeBotTelegram = telegram.subscribe
/** The host's Telegram bots, read when shown and again when one's connection changes. */
export const useBotTelegram = telegram.useView
