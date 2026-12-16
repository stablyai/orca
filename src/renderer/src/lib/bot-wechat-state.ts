// Each host's local WeChat iLink bots, read on demand and shared across connector surfaces.
import {
  BOT_WECHAT_OFF,
  type ConnectorWechatState
} from '../../../shared/connector-bot-wechat-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botWechatCalls } from './bot-wechat-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotWechatView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; wechat: ConnectorWechatState }
  | { status: 'failed'; error: string }

async function askWechat(hostId: ExecutionHostId): Promise<BotWechatView> {
  try {
    const result = await botWechatCalls(hostId).state()
    return result.ok
      ? { status: 'ready', wechat: result.value }
      : result.error === BOT_WECHAT_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

function wechatShape(current: BotWechatView): string | null {
  if (current.status !== 'ready') {
    return null
  }
  return JSON.stringify(
    current.wechat.bots.map((bot) => [
      bot.wechatBotId,
      bot.botId,
      bot.ownerUserId,
      bot.ownerName,
      bot.pollState,
      bot.lastError
    ])
  )
}

const wechat = createConnectorHostState<BotWechatView>({
  loading: { status: 'loading' },
  ask: askWechat,
  shape: wechatShape,
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotWechat = wechat.read
export const refreshBotWechat = wechat.refresh
export const subscribeBotWechat = wechat.subscribe
export const useBotWechat = wechat.useView
