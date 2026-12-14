import {
  DINGTALK_APP_IN_USE,
  DINGTALK_CLIENT_AUTH_FAILED,
  DINGTALK_CONNECTOR_OFF,
  DINGTALK_SETUP_FAILED,
  DingTalkBotParam,
  DingTalkConnectParam,
  DingTalkPeopleParam,
  DingTalkRegistrationParam
} from '../../../../shared/connector-bot-dingtalk-contract'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import type { DingTalkApp } from '../../../dingtalk/dingtalk-credential-store'
import { dingTalkHostFor } from '../../../dingtalk/dingtalk-host-install'
import type { DingTalkHostService } from '../../../dingtalk/dingtalk-host-service'
import type { DingTalkConnectHost, DingTalkSetup } from '../../../dingtalk/dingtalk-setup'
import { dingTalkConnectorOn } from '../../../dingtalk/dingtalk-switch'
import { defineMethod, type RpcContext } from '../core'

const rpc = createLocalConnectorRpc<RpcContext, DingTalkHostService, DingTalkApp | null>({
  offError: DINGTALK_CONNECTOR_OFF,
  isEnabled: dingTalkConnectorOn,
  getHost: (ctx) => dingTalkHostFor(ctx.runtime)?.service ?? null,
  getLifecycle: (ctx) => dingTalkHostFor(ctx.runtime)?.lifecycle,
  overwriteCredentials: async (path, app) => {
    const { DingTalkCredentialStore } = await import('../../../dingtalk/dingtalk-credential-store')
    await new DingTalkCredentialStore(path).overwriteWithApp(app)
  }
})
const admin = { permission: 'accounts-admin', share: 'not-shared' } as const
const safeErrors = [DINGTALK_APP_IN_USE, DINGTALK_CLIENT_AUTH_FAILED, DINGTALK_SETUP_FAILED]

function withSetup<T>(
  ctx: RpcContext,
  run: (setup: DingTalkSetup, host: DingTalkConnectHost) => Promise<T>
) {
  return rpc.withSetupHost<T>(ctx, async (host, recovery) => {
    try {
      const setup = await dingTalkHostFor(ctx.runtime)!.setup()
      return { ok: true, value: await run(setup, host ?? recovery!.overwriteAndStart) }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      return { ok: false, error: safeErrors.includes(message) ? message : DINGTALK_SETUP_FAILED }
    }
  })
}

export const BOT_DINGTALK_METHODS = [
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.startQr',
    params: DingTalkBotParam,
    handler: ({ botId }, ctx) =>
      withSetup(ctx, async (setup) => {
        const bot = ctx.runtime.bots.list().find((entry) => entry.id === botId)
        if (!bot || bot.dingtalkApp) {
          throw new Error(DINGTALK_APP_IN_USE)
        }
        return setup.registration.start(botId, ctx.signal)
      })
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.pollQr',
    params: DingTalkRegistrationParam,
    handler: ({ id }, ctx) => withSetup(ctx, (setup) => setup.registration.poll(id))
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.cancelQr',
    params: DingTalkRegistrationParam,
    handler: ({ id }, ctx) => withSetup(ctx, async (setup) => setup.registration.cancel(id))
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.finishQr',
    params: DingTalkRegistrationParam,
    handler: ({ id }, ctx) =>
      withSetup(ctx, (setup, host) =>
        setup.registration.finish(id, (botId, credentials, owner, robotName) =>
          setup.connect(host, botId, credentials, owner, robotName)
        )
      )
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.state',
    params: null,
    handler: (_p, ctx) => rpc.readState(ctx, (host) => host.state(), [])
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.people',
    params: DingTalkPeopleParam,
    handler: ({ clientId, query }, ctx) =>
      rpc.readState(ctx, (host) => host.people(clientId, query), { people: [] })
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.connectManual',
    params: DingTalkConnectParam,
    handler: ({ botId, ...credentials }, ctx) =>
      withSetup(ctx, (setup, host) => setup.connect(host, botId, credentials))
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.disconnect',
    params: DingTalkBotParam,
    handler: ({ botId }, ctx) => withSetup(ctx, (setup, host) => setup.disconnect(host, botId))
  }),
  defineMethod({
    ...admin,
    name: 'bots.dingtalk.diagnostics',
    params: null,
    handler: (_p, ctx) =>
      rpc.readState(ctx, (host) => ({ json: host.diagnosticsJson() }), { json: '{}' })
  })
] as const
