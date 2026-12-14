// Each host's local DingTalk robots, read on demand and shared across connector surfaces.
import {
  BOT_DINGTALK_OFF,
  type ConnectorDingTalkState
} from '../../../shared/connector-bot-dingtalk-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botDingTalkCalls } from './bot-dingtalk-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotDingTalkView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; dingtalk: ConnectorDingTalkState }
  | { status: 'failed'; error: string }

async function askDingTalk(hostId: ExecutionHostId): Promise<BotDingTalkView> {
  try {
    const result = await botDingTalkCalls(hostId).state()
    return result.ok
      ? { status: 'ready', dingtalk: result.value }
      : result.error === BOT_DINGTALK_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

function dingtalkShape(current: BotDingTalkView): string | null {
  if (current.status !== 'ready') {
    return null
  }
  return JSON.stringify(
    current.dingtalk.apps.map((app) => [
      app.clientId,
      app.robotName,
      app.ownerName,
      app.ownerStaffId,
      app.streamState,
      app.streamFailureReason,
      app.pairingCode,
      app.lastInboundMessageAt
    ])
  )
}

const dingtalk = createConnectorHostState<BotDingTalkView>({
  loading: { status: 'loading' },
  ask: askDingTalk,
  shape: dingtalkShape,
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotDingTalk = dingtalk.read
export const refreshBotDingTalk = dingtalk.refresh
export const subscribeBotDingTalk = dingtalk.subscribe
export const useBotDingTalk = dingtalk.useView
