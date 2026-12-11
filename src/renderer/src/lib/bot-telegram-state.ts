// Each host's local Telegram bots, read on demand and shared across connector surfaces.
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramState
} from '../../../shared/connector-bot-telegram-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { useEffect } from 'react'
import { botTelegramCalls } from './bot-connector-host-calls'
import { onBotsChanged } from './bots-changed-window-event'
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
            b.ownerTelegramUserId
          ])
        ),
  returnUrl: () => null
})

export const readBotTelegram = telegram.read
export const refreshBotTelegram = telegram.refresh
export const subscribeBotTelegram = telegram.subscribe

// One listener per host however many surfaces show it; each counts itself in and out.
const following = new Map<ExecutionHostId, { count: number; stop: () => void }>()

function followHost(hostId: ExecutionHostId): () => void {
  const entry = following.get(hostId) ?? {
    count: 0,
    // The host reports a poller's state change as a settings change; a host with Telegram off is skipped.
    stop: onBotsChanged(
      () => {
        // A failed read tries again too, so the card recovers once the host answers.
        const { status } = telegram.read(hostId)
        if (status === 'ready' || status === 'failed') {
          void telegram.refresh(hostId)
        }
      },
      hostId,
      { kinds: ['settings'] }
    )
  }
  entry.count += 1
  following.set(hostId, entry)
  return () => {
    entry.count -= 1
    if (entry.count === 0) {
      entry.stop()
      following.delete(hostId)
    }
  }
}

/** The host's Telegram bots, read when shown and again when one's connection changes. */
export function useBotTelegram(hostId: ExecutionHostId, shown = true): BotTelegramView {
  const view = telegram.useView(hostId, shown)
  useEffect(() => (shown ? followHost(hostId) : undefined), [hostId, shown])
  return view
}
