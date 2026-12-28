// A host's Feishu/Lark setup (`bots.lark.*`), run on that host through the shared connector call.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ConnectorLarkAppStatus,
  ConnectorLarkCheckApprovalResult,
  ConnectorLarkDiagnosticsResult,
  ConnectorLarkHearsAppsResult,
  ConnectorLarkManualConnectResult,
  ConnectorLarkPeopleResult,
  ConnectorLarkQrPollResult,
  ConnectorLarkQrStartResult,
  ConnectorLarkState,
  LarkRegion,
  LarkOwnerDmSelection,
  LarkOwnerDmSettings
} from '../../../shared/connector-bot-lark-contract'
import { connectorHostCall as call } from './bot-connector-host-calls'

export function botLarkCalls(hostId: ExecutionHostId) {
  return {
    ownerDm: (args: {
      botId: string
      appId: string
      selection?: LarkOwnerDmSelection
      confirmRecovery?: string
    }) => call<LarkOwnerDmSettings>(hostId, 'bots.lark.ownerDm', args),
    state: () => call<ConnectorLarkState>(hostId, 'bots.lark.state'),
    startQr: (args: { botId: string; region: LarkRegion }) =>
      call<ConnectorLarkQrStartResult>(hostId, 'bots.lark.startQr', args),
    pollQr: (args: { sessionId: string }) =>
      call<ConnectorLarkQrPollResult>(hostId, 'bots.lark.pollQr', args),
    cancelQr: (args: { sessionId: string }) => call<undefined>(hostId, 'bots.lark.cancelQr', args),
    connectManual: (args: {
      botId: string
      region: LarkRegion
      appId: string
      appSecret: string
      replaceAppId?: string
    }) => call<ConnectorLarkManualConnectResult>(hostId, 'bots.lark.connectManual', args),
    completePairing: (args: { appId: string }) =>
      call<{ paired: boolean; ownerOpenId?: string; app?: ConnectorLarkAppStatus }>(
        hostId,
        'bots.lark.completePairing',
        args
      ),
    checkApproval: (args: { appId: string }) =>
      call<ConnectorLarkCheckApprovalResult>(hostId, 'bots.lark.checkApproval', args),
    people: (args: { appId: string; query: string }) =>
      call<ConnectorLarkPeopleResult>(hostId, 'bots.lark.people', args),
    hearsApps: (args: { appId: string }) =>
      call<ConnectorLarkHearsAppsResult>(hostId, 'bots.lark.hearsApps', args),
    disconnect: (args: { botId: string; appId: string }) =>
      call<undefined>(hostId, 'bots.lark.disconnect', args),
    exportDiagnostics: (args: { appId: string }) =>
      call<ConnectorLarkDiagnosticsResult>(hostId, 'bots.lark.exportDiagnostics', args)
  }
}
