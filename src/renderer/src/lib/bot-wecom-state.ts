// Each host's WeCom Smart Bots (智能机器人长连接), read on demand and shared across connector surfaces.
import { BOT_WECOM_OFF, type ConnectorWeComState } from '#shared/connector-bot-wecom-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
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

function wecomShape(current: BotWeComView): string | null {
  if (current.status !== 'ready') {
    return null
  }
  return JSON.stringify(
    current.wecom.bots.map((b) => [
      b.wecomBotId,
      b.botId,
      b.botName,
      b.ownerWeComUserId,
      b.ownerName,
      b.connectionState,
      b.lastError,
      b.lastInboundMessageAt,
      b.pairingCode
    ])
  )
}

const wecom = createConnectorHostState<BotWeComView>({
  loading: { status: 'loading' },
  ask: askWeCom,
  shape: wecomShape,
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotWeCom = wecom.read
export const refreshBotWeCom = wecom.refresh
export const useBotWeCom = wecom.useView
