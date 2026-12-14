// Host RPC methods for the personal Weixin connector: bind scan, owner confirmation, retry, disconnect.
import { BOT_WEIXIN_OFF } from '../../../../shared/connector-bot-weixin-contract'
import {
  BotWeixinAccount,
  BotWeixinConfirmOwner,
  BotWeixinDisconnect,
  BotWeixinLogin,
  BotWeixinVerifyCode
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { diagnosticsJson, resolveOrcaVersion } from '../../../connector-cloud/connector-diagnostics'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import {
  WeixinCredentialStore,
  type WeixinAccountCredential
} from '../../../weixin/weixin-credential-store'
import { buildWeixinDiagnosticsBundle } from '../../../weixin/weixin-diagnostics'
import type { WeixinHostService } from '../../../weixin/weixin-host-service'
import { weixinConnectorOn } from '../../../weixin/weixin-switch'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

type WeixinRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
const ok = <T>(value: T): WeixinRpcResult<T> => ({ ok: true, value })
const fail = <T>(error: string): WeixinRpcResult<T> => ({ ok: false, error })

const weixinRpc = createLocalConnectorRpc<RpcContext, WeixinHostService, WeixinAccountCredential>({
  offError: BOT_WEIXIN_OFF,
  isEnabled: weixinConnectorOn,
  getHost: (ctx) => ctx.runtime.weixin.service,
  getLifecycle: (ctx) => ctx.runtime.weixin.lifecycle,
  overwriteCredentials: (filePath, credential) =>
    new WeixinCredentialStore(filePath).overwriteWithAccount(credential)
})

export const BOT_WEIXIN_METHODS = [
  defineMethod({
    name: 'bots.weixin.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_p, ctx) =>
      weixinRpc.readState(ctx, (host) => ({ accounts: host.listStatuses() }), { accounts: [] })
  }),
  defineMethod({
    name: 'bots.weixin.startLogin',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeixinLogin,
    handler: ({ botId }, ctx) =>
      weixinRpc.withSetupHost(ctx, async (host) => {
        if (!host || !ctx.runtime.bots.list().some((bot) => bot.id === botId)) {
          return fail(host ? 'bot_not_found' : BOT_WEIXIN_OFF)
        }
        const status = await host.startLogin(botId)
        return status.state === 'failed'
          ? ok({ status: 'failed' as const, ...(status.reason ? { reason: status.reason } : {}) })
          : ok({
              status: 'waiting' as const,
              ...(status.qrContent ? { qrContent: status.qrContent } : {})
            })
      })
  }),
  defineMethod({
    name: 'bots.weixin.pollLogin',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_p, ctx) =>
      weixinRpc.readState(
        ctx,
        (host) => {
          const status = host.loginStatus()
          const account = status.ilinkBotId
            ? host.listStatuses().find((entry) => entry.ilinkBotId === status.ilinkBotId)
            : undefined
          return {
            status: status.state,
            ...(status.qrContent ? { qrContent: status.qrContent } : {}),
            ...(status.refreshCount ? { refreshCount: status.refreshCount } : {}),
            ...(status.reason ? { reason: status.reason } : {}),
            ...(account ? { account } : {})
          }
        },
        { status: 'idle' as const }
      )
  }),
  defineMethod({
    name: 'bots.weixin.submitVerifyCode',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeixinVerifyCode,
    handler: ({ code }, ctx) =>
      weixinRpc.withHost(ctx, async (host) =>
        host.submitLoginVerifyCode(code) ? ok(undefined) : fail('verify_code_not_expected')
      )
  }),
  defineMethod({
    name: 'bots.weixin.cancelLogin',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_p, ctx) =>
      weixinRpc.withHost(ctx, async (host) => {
        host.cancelLogin()
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.weixin.confirmOwner',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeixinConfirmOwner,
    handler: ({ ilinkBotId, userId, name }, ctx) =>
      weixinRpc.withHost(ctx, async (host) => {
        const account = await host.confirmOwner(ilinkBotId, userId, name)
        return account ? ok(account) : fail('not_connected')
      })
  }),
  defineMethod({
    name: 'bots.weixin.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeixinAccount,
    handler: ({ ilinkBotId }, ctx) =>
      weixinRpc.withHost(ctx, async (host) => {
        const outcome = await host.retryPoller(ilinkBotId)
        return outcome === 'restarted' ? ok(undefined) : fail(outcome)
      })
  }),
  defineMethod({
    name: 'bots.weixin.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeixinDisconnect,
    handler: ({ ilinkBotId }, ctx) =>
      weixinRpc.withHost(ctx, async (host) => {
        host.cancelLogin()
        await host.detachAccount(ilinkBotId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.weixin.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeixinAccount,
    handler: ({ ilinkBotId }, ctx) =>
      weixinRpc.withHost(ctx, async (host) =>
        ok(
          diagnosticsJson(
            buildWeixinDiagnosticsBundle({
              credential: host.getCredential(ilinkBotId),
              poller: host.getPollerDiagnostics(ilinkBotId),
              replyProblem: host.getReplyProblem(ilinkBotId),
              ignores: host.listIgnored(ilinkBotId),
              orcaVersion: resolveOrcaVersion()
            })
          )
        )
      )
  })
] as const
