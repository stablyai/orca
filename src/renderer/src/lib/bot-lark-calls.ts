// A host's Feishu/Lark setup (`bots.lark.*`), run on that host through the shared connector call.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { LarkRegion } from '../../../shared/connector-bot-lark-contract'
import { BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { connectorHostCall as call } from './bot-connector-host-calls'

export function botLarkCalls(hostId: ExecutionHostId) {
  return {
    state: () => call(hostId, 'bots.lark.state'),
    startQr: (args: { botId: string; region: LarkRegion }) =>
      call(hostId, 'bots.lark.startQr', args),
    pollQr: (args: { sessionId: string }) => call(hostId, 'bots.lark.pollQr', args),
    cancelQr: (args: { sessionId: string }) => call(hostId, 'bots.lark.cancelQr', args),
    connectManual: (args: {
      botId: string
      region: LarkRegion
      appId: string
      appSecret: string
      serverAddress?: string
      replaceAppId?: string
    }) =>
      // A host too old for the address would send the secret to the public server.
      call(
        hostId,
        'bots.lark.connectManual',
        args,
        undefined,
        args.serverAddress
          ? { requiredCapability: BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY }
          : undefined
      ),
    completePairing: (args: { appId: string }) => call(hostId, 'bots.lark.completePairing', args),
    checkApproval: (args: { appId: string }) => call(hostId, 'bots.lark.checkApproval', args),
    people: (args: { appId: string; query: string }) => call(hostId, 'bots.lark.people', args),
    hearsApps: (args: { appId: string }) => call(hostId, 'bots.lark.hearsApps', args),
    disconnect: (args: { botId: string; appId: string }) =>
      call(hostId, 'bots.lark.disconnect', args),
    exportDiagnostics: (args: { appId: string }) =>
      call(hostId, 'bots.lark.exportDiagnostics', args)
  }
}
