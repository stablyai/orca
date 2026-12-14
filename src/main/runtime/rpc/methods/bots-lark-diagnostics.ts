// `bots.lark.exportDiagnostics`: a redacted diagnostics bundle for one Feishu/Lark app.
import type {
  ConnectorLarkDiagnosticsResult,
  ConnectorLarkResult
} from '../../../../shared/connector-bot-lark-contract'
import { BotLarkAppId } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { buildLarkDiagnosticsBundle } from '../../../lark/lark-diagnostics'
import { defineMethod } from '../core'
import { fail, larkRpc, ok } from './bots-lark-rpc'

export const BOT_LARK_DIAGNOSTICS_METHODS = [
  defineMethod({
    name: 'bots.lark.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkDiagnosticsResult>> =>
      larkRpc.withHost(ctx, async (host) => {
        const app = (await host.listAppStates()).find((entry) => entry.appId === appId)
        if (!app) {
          return fail('app_not_found')
        }
        return ok({
          json: JSON.stringify(
            buildLarkDiagnosticsBundle({
              region: app.region,
              appId: app.appId,
              wsState: app.wsState,
              wsHistory: app.wsHistory,
              apiErrors: app.apiErrors,
              groupMsgStatus: app.groupMsgStatus
            }),
            null,
            2
          )
        })
      })
  })
]
