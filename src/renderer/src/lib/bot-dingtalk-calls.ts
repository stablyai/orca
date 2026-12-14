// A host's DingTalk setup (`bots.dingtalk.*`), run on that host through the shared connector call.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ConnectorDingTalkConnectResult,
  ConnectorDingTalkDiagnosticsResult,
  ConnectorDingTalkPairingResult,
  ConnectorDingTalkPeopleResult,
  ConnectorDingTalkQrPollResult,
  ConnectorDingTalkQrStartResult,
  ConnectorDingTalkState
} from '../../../shared/connector-bot-dingtalk-contract'
import { connectorHostCall as call } from './bot-connector-host-calls'

export function botDingTalkCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorDingTalkState>(hostId, 'bots.dingtalk.state'),
    startQr: (args: { botId: string }) =>
      call<ConnectorDingTalkQrStartResult>(hostId, 'bots.dingtalk.startQr', args),
    pollQr: (args: { sessionId: string }) =>
      call<ConnectorDingTalkQrPollResult>(hostId, 'bots.dingtalk.pollQr', args),
    cancelQr: (args: { sessionId: string }) =>
      call<undefined>(hostId, 'bots.dingtalk.cancelQr', args),
    connectManual: (args: {
      botId: string
      clientId: string
      clientSecret: string
      replaceClientId?: string
    }) => call<ConnectorDingTalkConnectResult>(hostId, 'bots.dingtalk.connectManual', args),
    completePairing: (args: { clientId: string }) =>
      call<ConnectorDingTalkPairingResult>(hostId, 'bots.dingtalk.completePairing', args),
    people: (args: { clientId: string; query: string }) =>
      call<ConnectorDingTalkPeopleResult>(hostId, 'bots.dingtalk.people', args),
    disconnect: (args: { botId: string; clientId: string }) =>
      call<undefined>(hostId, 'bots.dingtalk.disconnect', args),
    exportDiagnostics: (args: { clientId: string }) =>
      call<ConnectorDingTalkDiagnosticsResult>(hostId, 'bots.dingtalk.exportDiagnostics', args)
  }
}
