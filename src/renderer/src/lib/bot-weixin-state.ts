// Each host's personal Weixin accounts, read on demand and shared across connector surfaces.
import {
  BOT_WEIXIN_OFF,
  type ConnectorWeixinState
} from '../../../shared/connector-bot-weixin-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botWeixinCalls } from './bot-weixin-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotWeixinView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; weixin: ConnectorWeixinState }
  | { status: 'failed'; error: string }

async function askWeixin(hostId: ExecutionHostId): Promise<BotWeixinView> {
  try {
    const result = await botWeixinCalls(hostId).state()
    return result.ok
      ? { status: 'ready', weixin: result.value }
      : result.error === BOT_WEIXIN_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

const weixin = createConnectorHostState<BotWeixinView>({
  loading: { status: 'loading' },
  ask: askWeixin,
  shape: (cur) =>
    cur.status !== 'ready'
      ? null
      : JSON.stringify(
          cur.weixin.accounts.map((a) => [
            a.ilinkBotId,
            a.pollState,
            a.ownerUserId,
            a.pendingOwnerUserId,
            a.lastError
          ])
        ),
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotWeixin = weixin.read
export const refreshBotWeixin = weixin.refresh
export const subscribeBotWeixin = weixin.subscribe
/** The host's Weixin accounts, read when shown and again when a connection changes. */
export const useBotWeixin = weixin.useView
