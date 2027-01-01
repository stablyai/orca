import type { Bot } from '#shared/bot-types'
import type {
  ConnectorWeComConnectResult,
  ConnectorWeComResult,
  ConnectorWeComState
} from '#shared/connector-bot-wecom-contract'
import {
  diagnosticsJson,
  resolveOrcaVersion
} from '../../../../../connector-cloud/connector-diagnostics'
import {
  BotWeComBotId,
  BotWeComConnect,
  BotWeComDisconnect,
  BotWeComPeople
} from '#shared/rpc-contract/bots-connector-setup-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import {
  botShareScopeOf,
  endSignInWithAccess,
  holdToSharedAgent,
  requireStillFullAccess
} from '../../../../../bots/team-share/bot-share-chats'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { defineMethod, type RpcContext } from '../../../core'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'
import { connectWeComWithCredentials, disconnectWeComBot, fail, ok, wecomRpc } from './wecom-rpc'

const updateBot = (ctx: RpcContext) => (botId: string, updater: (saved: Bot) => Partial<Bot>) =>
  ctx.runtime.parts.bots.records.update(botId, updater)

const wecomBotsLinkedWith = (ctx: RpcContext, botWid: string) =>
  ctx.runtime.parts.bots.records
    .list()
    .flatMap((b) => b.wecomBots ?? [])
    .find((w) => w.wecomBotId === botWid)

export const BOT_WECOM_METHODS = [
  defineMethod({
    name: 'bots.wecom.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'refused', teammate: MEMBER_FILTERED },
    params: null,
    handler: async (_params, ctx): Promise<ConnectorWeComResult<ConnectorWeComState>> =>
      viewedAnswer(
        await wecomRpc.readState(ctx, async (host) => ({ bots: await host.listBotStates() }), {
          bots: []
        }),
        botShareScopedView(ctx)?.['bots.wecom.state']
      )
  }),
  defineMethod({
    name: 'bots.wecom.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComConnect,
    handler: async (
      { botId, botWid, secret, wsUrl, replaceBotWid },
      ctx
    ): Promise<RpcResultByMethod['bots.wecom.connect']> => {
      holdToSharedAgent(ctx, botId)
      // Best-effort wake on revocation; rollback re-checks access because endWithAccess is async.
      const ended = new AbortController()
      let isOpen = true
      endSignInWithAccess(ctx, {
        isOpen: () => isOpen,
        end: () => ended.abort(new Error('denied'))
      })
      const shouldProceed = (): boolean => {
        if (ended.signal.aborted) {
          return false
        }
        try {
          requireStillFullAccess(ctx)
          return true
        } catch {
          return false
        }
      }
      try {
        const res = await wecomRpc.withSetupHost(ctx, async (host, recovery) => {
          const bots = ctx.runtime.parts.bots.records.list()
          const bot = bots.find((b) => b.id === botId)
          if (!shouldProceed()) {
            return ok<ConnectorWeComConnectResult>({ status: 'auth_error', error: 'denied' })
          }
          const value: ConnectorWeComConnectResult = bot
            ? await connectWeComWithCredentials({
                host: host ?? recovery!.overwriteAndStart,
                allBots: bots,
                bot,
                botWid,
                secret,
                ...(wsUrl ? { wsUrl } : {}),
                ...(replaceBotWid ? { replaceBotWid } : {}),
                shouldProceed
              })
            : { status: 'auth_error', error: 'bot_not_found' }
          return ok(value)
        })
        return res.ok ? ok(res.value) : fail(res.error)
      } finally {
        isOpen = false
      }
    }
  }),
  defineMethod({
    name: 'bots.wecom.claimState',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComBotId,
    handler: ({ botWid }, ctx): Promise<RpcResultByMethod['bots.wecom.claimState']> => {
      holdToSharedAgent(ctx, wecomBotsLinkedWith(ctx, botWid) ? botOwnerId(ctx, botWid) : undefined)
      return wecomRpc.withHost(ctx, async (host) => {
        const { code, bot } = await host.claimState(botWid)
        const cred = await host.getCredential(botWid)
        const known = bot ?? (await host.listBotStates()).find((b) => b.wecomBotId === botWid)
        if (bot?.ownerWeComUserId || cred?.ownerUserId) {
          return known
            ? ok({ status: 'claimed' as const, bot: known })
            : fail('wecom_not_connected')
        }
        if (!code || !known) {
          return fail('wecom_not_connected')
        }
        return ok({ status: 'pending' as const, bot: known, code })
      })
    }
  }),
  defineMethod({
    name: 'bots.wecom.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComBotId,
    handler: ({ botWid }, ctx): Promise<RpcResultByMethod['bots.wecom.retry']> =>
      wecomRpc.withHost(ctx, async (host) => {
        await host.retry(botWid)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.wecom.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: 'accountWide'
    },
    params: BotWeComPeople,
    handler: ({ botWid, query }, ctx): Promise<RpcResultByMethod['bots.wecom.people']> =>
      wecomRpc.withHost(ctx, async (host) => ok(await host.findPeople(botWid, query)))
  }),
  defineMethod({
    name: 'bots.wecom.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComDisconnect,
    handler: ({ botId, botWid }, ctx): Promise<RpcResultByMethod['bots.wecom.disconnect']> => {
      holdToSharedAgent(ctx, botId)
      return wecomRpc.withHost(ctx, async (host) => {
        await disconnectWeComBot(host, updateBot(ctx), botId, botWid)
        return ok(undefined)
      })
    }
  }),
  defineMethod({
    name: 'bots.wecom.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComBotId,
    handler: ({ botWid }, ctx): Promise<RpcResultByMethod['bots.wecom.exportDiagnostics']> =>
      wecomRpc.withHost(ctx, async (host) =>
        ok(
          diagnosticsJson({
            ...(await host.diagnostics(botWid)),
            orcaVersion: resolveOrcaVersion(),
            scoped: botShareScopeOf(ctx) !== null
          })
        )
      )
  })
] as const

function botOwnerId(ctx: RpcContext, botWid: string): string | undefined {
  return ctx.runtime.parts.bots.records
    .list()
    .find((b) => (b.wecomBots ?? []).some((w) => w.wecomBotId === botWid))?.id
}
