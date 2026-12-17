// Host RPC methods for local WeChat iLink setup, state and disconnect.
import * as fs from 'node:fs/promises'
import {
  BOT_WECHAT_OFF,
  BOT_WECHAT_TOKEN_REJECTED,
  BOT_WECHAT_LINK_LIMIT,
  type ConnectorWechatQrPollResult,
  type ConnectorWechatQrStartResult,
  type ConnectorWechatState
} from '../../../../shared/connector-bot-wechat-contract'
import {
  BotWechatBotId,
  BotWechatConnect,
  BotWechatDisconnect,
  BotWechatQrPoll,
  BotWechatQrSession,
  BotWechatSend,
  BotWechatStartQr
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import { wechatConnectorOn } from '../../../wechat/wechat-switch'
import { WechatCredentialStore } from '../../../wechat/wechat-credential-store'
import type { WechatHostService } from '../../../wechat/wechat-host-service'
import { connectWechatBot } from '../../../wechat/wechat-setup-service'
import {
  cancelWechatQrSession,
  pollWechatQrSession,
  startWechatQrSession
} from '../../../wechat/wechat-qr-login'
import type { WechatBotCredentialInput } from '../../../wechat/wechat-credential-store'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

type WechatResult<T> = { ok: true; value: T } | { ok: false; error: string }

const ok = <T>(value: T): WechatResult<T> => ({ ok: true, value })
const fail = <T>(error: string): WechatResult<T> => ({ ok: false, error })

const wechatRpc = createLocalConnectorRpc<RpcContext, WechatHostService, WechatBotCredentialInput>({
  offError: BOT_WECHAT_OFF,
  isEnabled: wechatConnectorOn,
  getHost: (ctx) => ctx.runtime.wechatHost,
  getLifecycle: (ctx) => ctx.runtime.wechatHostLifecycle,
  overwriteCredentials: (filePath, cred) =>
    new WechatCredentialStore(filePath).overwriteWithBot({
      wechatBotId: cred.wechatBotId,
      token: cred.token,
      botId: cred.botId,
      ownerUserId: cred.ownerUserId,
      ...(cred.ownerName ? { ownerName: cred.ownerName } : {})
    })
})

export const BOT_WECHAT_METHODS = [
  defineMethod({
    name: 'bots.wechat.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx): Promise<WechatResult<ConnectorWechatState>> =>
      wechatRpc.readState(ctx, async (host) => ({ bots: await host.listBotStates() }), { bots: [] })
  }),
  defineMethod({
    name: 'bots.wechat.connectToken',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatConnect,
    handler: (params, ctx): Promise<WechatResult<{ wechatBotId: string; error?: string }>> =>
      wechatRpc.withSetupHost(ctx, async (host, recovery) => {
        const result = await connectWechatBot(
          host,
          (id, updater) => ctx.runtime.bots.update(id, updater),
          ctx.runtime.bots.list(),
          params,
          recovery
        )
        if (result.status === 'connected') {
          ctx.runtime.notifyBotsChanged({ kinds: ['settings'] })
          return ok({ wechatBotId: result.wechatBotId })
        }
        if (result.status === 'auth_error') {
          // Showed the owner what to fix, with the code the renderer's dialog knows.
          return ok({
            wechatBotId: '',
            error: result.error === 'token_rejected' ? BOT_WECHAT_TOKEN_REJECTED : result.error
          })
        }
        if (result.error === BOT_WECHAT_LINK_LIMIT || result.error === 'wechat_off') {
          return fail(result.error)
        }
        return fail(result.error)
      })
  }),
  defineMethod({
    name: 'bots.wechat.startQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatStartQr,
    handler: (
      { botId, replaceWechatBotId },
      ctx
    ): Promise<WechatResult<ConnectorWechatQrStartResult>> =>
      wechatRpc.withSetupHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((entry) => entry.id === botId)
        if (!bot) {
          return fail('bot_not_found')
        }
        return startWechatQrSession(botId, replaceWechatBotId)
      })
  }),
  defineMethod({
    name: 'bots.wechat.pollQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatQrPoll,
    handler: ({ sessionId, verifyCode }, ctx): Promise<WechatResult<ConnectorWechatQrPollResult>> =>
      wechatRpc.withSetupHost(ctx, (host, recovery) =>
        pollWechatQrSession(
          host,
          (id, updater) => ctx.runtime.bots.update(id, updater),
          ctx.runtime.bots.list(),
          sessionId,
          verifyCode,
          recovery
        )
      )
  }),
  defineMethod({
    name: 'bots.wechat.cancelQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatQrSession,
    handler: ({ sessionId }, ctx): Promise<WechatResult<undefined>> =>
      wechatRpc.withSetupHost(ctx, async () => {
        cancelWechatQrSession(sessionId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.wechat.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatBotId,
    handler: ({ wechatBotId }, ctx): Promise<WechatResult<undefined>> =>
      wechatRpc.withHost(ctx, async (host) => {
        const credential = await host.credentialStore.getBot(wechatBotId)
        if (!credential) {
          return fail('wechat_bot_not_found')
        }
        await host.disconnectBot(wechatBotId)
        // A concurrent setup may have saved a newer credential for the same account; retry the
        // freshest one so a replacement is not rolled back by this stale snapshot.
        const fresh = (await host.credentialStore.getBot(wechatBotId)) ?? credential
        const connected = await host.connectBot(fresh)
        return connected ? ok(undefined) : fail('not_connected')
      })
  }),
  defineMethod({
    name: 'bots.wechat.sendMessage',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatSend,
    handler: (params, ctx): Promise<WechatResult<{ messageId: string }>> =>
      wechatRpc.withHost(ctx, async (host) => {
        // Admin-initiated send by design: accounts-admin only, and the configured owner is
        // always the recipient, so this path may start a send outside the reply workflow; a
        // caller-supplied contextToken is echoed as-is, the stored one is the fallback.
        try {
          if (params.kind === 'text') {
            if (!params.text) {
              return fail('text_required')
            }
            const result = await host.sendOwnerTextMessage(
              params.wechatBotId,
              params.text,
              params.contextToken
            )
            return ok({ messageId: result.messageId })
          }
          if (!params.filePath) {
            return fail('filePath_required')
          }
          const stat = await fs.stat(params.filePath)
          if (!stat.isFile()) {
            return fail('file_not_found')
          }
          if (params.kind === 'image') {
            const result = await host.sendImageMessage(params.wechatBotId, {
              filePath: params.filePath,
              ...(params.text ? { caption: params.text } : {}),
              ...(params.contextToken ? { contextToken: params.contextToken } : {})
            })
            return ok({ messageId: result.messageId })
          }
          if (params.kind === 'voice') {
            const result = await host.sendVoiceMessage(params.wechatBotId, {
              filePath: params.filePath,
              ...(params.text ? { caption: params.text } : {}),
              ...(params.contextToken ? { contextToken: params.contextToken } : {}),
              ...(params.encodeType !== undefined ? { encodeType: params.encodeType } : {}),
              ...(params.sampleRate !== undefined ? { sampleRate: params.sampleRate } : {}),
              ...(params.bitsPerSample !== undefined
                ? { bitsPerSample: params.bitsPerSample }
                : {}),
              ...(params.playtimeMs !== undefined ? { playtimeMs: params.playtimeMs } : {})
            })
            return ok({ messageId: result.messageId })
          }
          const result = await host.sendFileMessage(params.wechatBotId, {
            filePath: params.filePath,
            ...(params.fileName ? { fileName: params.fileName } : {}),
            ...(params.text ? { caption: params.text } : {}),
            ...(params.contextToken ? { contextToken: params.contextToken } : {})
          })
          return ok({ messageId: result.messageId })
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error))
        }
      })
  }),
  defineMethod({
    name: 'bots.wechat.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWechatDisconnect,
    handler: ({ botId, wechatBotId }, ctx): Promise<WechatResult<undefined>> =>
      wechatRpc.withHost(ctx, async (host) => {
        const credential = await host.credentialStore.getBot(wechatBotId)
        if (credential && credential.botId !== botId) {
          return fail('wechat_bot_not_found')
        }
        await host.disconnectBot(wechatBotId, { deleteCredentials: true })
        await ctx.runtime.bots
          .update(botId, (saved) => ({
            ...saved,
            wechatBots: (saved.wechatBots ?? []).filter((wx) => wx.wechatBotId !== wechatBotId),
            members: saved.members.filter(
              (m) => !(m.source === 'wechat' && m.workspaceId === wechatBotId)
            )
          }))
          .catch((error: unknown) => {
            if (!(error instanceof Error && error.message === 'bot_not_found')) {
              throw error
            }
          })
        ctx.runtime.notifyBotsChanged({ kinds: ['settings'] })
        return ok(undefined)
      })
  })
]
