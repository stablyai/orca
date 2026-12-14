// Each host's local WeCom bots, read on demand and shared across connector surfaces.
import {
  BOT_WECOM_OFF,
  type ConnectorWeComState
} from '../../../shared/connector-bot-wecom-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botWeComCalls } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotWeComView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; wecom: ConnectorWeComState }
  | { status: 'failed'; error: string }

async function askWeCom(hostId: ExecutionHostId): Promise<BotWeComView> {
  try {
    const result = await botWeComCalls(hostId).state()
    return result.ok
      ? { status: 'ready', wecom: result.value }
      : result.error === BOT_WECOM_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

const wecom = createConnectorHostState<BotWeComView>({
  loading: { status: 'loading' },
  ask: askWeCom,
  shape: (view) =>
    view.status !== 'ready'
      ? null
      : JSON.stringify(
          view.wecom.bots.map((bot) => [
            bot.wecomBotId,
            bot.connectionState,
            bot.failureReason,
            bot.ownerWecomUserId,
            bot.pairingCode,
            bot.lastInboundMessageAt
          ])
        ),
  returnUrl: () => null,
  // A failed read tries again too, so the card recovers once the host answers; off hosts are skipped.
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotWeCom = wecom.read
export const refreshBotWeCom = wecom.refresh
export const subscribeBotWeCom = wecom.subscribe
/** The host's WeCom bots, read when shown and again when one's connection changes. */
export const useBotWeCom = wecom.useView
