// Personal Weixin setup (`bots.weixin.*`), run on the host that holds the account.
import { connectorHostCall } from './bot-connector-host-calls'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ConnectorWeixinAccountStatus,
  ConnectorWeixinDiagnosticsResult,
  ConnectorWeixinLoginPollResult,
  ConnectorWeixinStartLoginResult,
  ConnectorWeixinState
} from '../../../shared/connector-bot-weixin-contract'

export function botWeixinCalls(hostId: ExecutionHostId) {
  return {
    state: () => connectorHostCall<ConnectorWeixinState>(hostId, 'bots.weixin.state'),
    startLogin: (args: { botId: string }) =>
      connectorHostCall<ConnectorWeixinStartLoginResult>(hostId, 'bots.weixin.startLogin', args),
    pollLogin: () =>
      connectorHostCall<ConnectorWeixinLoginPollResult>(hostId, 'bots.weixin.pollLogin'),
    submitVerifyCode: (args: { code: string }) =>
      connectorHostCall<undefined>(hostId, 'bots.weixin.submitVerifyCode', args),
    cancelLogin: () => connectorHostCall<undefined>(hostId, 'bots.weixin.cancelLogin'),
    confirmOwner: (args: { ilinkBotId: string; userId: string; name?: string }) =>
      connectorHostCall<ConnectorWeixinAccountStatus>(hostId, 'bots.weixin.confirmOwner', args),
    retry: (args: { ilinkBotId: string }) =>
      connectorHostCall<undefined>(hostId, 'bots.weixin.retry', args),
    disconnect: (args: { botId: string; ilinkBotId: string }) =>
      connectorHostCall<undefined>(hostId, 'bots.weixin.disconnect', args),
    exportDiagnostics: (args: { ilinkBotId: string }) =>
      connectorHostCall<ConnectorWeixinDiagnosticsResult>(
        hostId,
        'bots.weixin.exportDiagnostics',
        args
      )
  }
}
