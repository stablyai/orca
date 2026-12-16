// A host's WeChat iLink setup (`bots.wechat.*`), run on that host through the shared connector call.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ConnectorWechatQrPollResult,
  ConnectorWechatQrStartResult,
  ConnectorWechatState
} from '../../../shared/connector-bot-wechat-contract'
import { connectorHostCall as call } from './bot-connector-host-calls'

export function botWechatCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorWechatState>(hostId, 'bots.wechat.state'),
    startQr: (args: { botId: string }) =>
      call<ConnectorWechatQrStartResult>(hostId, 'bots.wechat.startQr', args),
    pollQr: (args: { sessionId: string; verifyCode?: string }) =>
      call<ConnectorWechatQrPollResult>(hostId, 'bots.wechat.pollQr', args),
    cancelQr: (args: { sessionId: string }) =>
      call<undefined>(hostId, 'bots.wechat.cancelQr', args),
    connectToken: (args: {
      botId: string
      token: string
      ownerUserId: string
      ownerName?: string
      replaceWechatBotId?: string
    }) => call<{ wechatBotId: string; error?: string }>(hostId, 'bots.wechat.connectToken', args),
    retry: (args: { wechatBotId: string }) => call<undefined>(hostId, 'bots.wechat.retry', args),
    disconnect: (args: { botId: string; wechatBotId: string }) =>
      call<undefined>(hostId, 'bots.wechat.disconnect', args)
  }
}
