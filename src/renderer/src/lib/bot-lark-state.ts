// Each host's local Feishu/Lark apps, read on demand and shared across connector surfaces.
import { BOT_LARK_OFF, type ConnectorLarkState } from '../../../shared/connector-bot-lark-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botLarkCalls } from './bot-lark-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotLarkView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; lark: ConnectorLarkState }
  | { status: 'failed'; error: string }

async function askLark(hostId: ExecutionHostId): Promise<BotLarkView> {
  try {
    const result = await botLarkCalls(hostId).state()
    return result.ok
      ? { status: 'ready', lark: result.value }
      : result.error === BOT_LARK_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

function larkShape(current: BotLarkView): string | null {
  if (current.status !== 'ready') {
    return null
  }
  return JSON.stringify(
    current.lark.apps.map((app) => [
      app.appId,
      app.region,
      app.botName,
      app.tenantName,
      app.ownerName,
      app.wsState,
      app.wsFailureReason,
      app.wsFailureDetail,
      app.groupMsgStatus,
      app.appEnabled,
      app.canSendReplies,
      app.ownerOpenId,
      app.pairingCode,
      app.lastInboundMessageAt
    ])
  )
}

const lark = createConnectorHostState<BotLarkView>({
  loading: { status: 'loading' },
  ask: askLark,
  shape: larkShape,
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotLark = lark.read
export const refreshBotLark = lark.refresh
export const subscribeBotLark = lark.subscribe
export const useBotLark = lark.useView
