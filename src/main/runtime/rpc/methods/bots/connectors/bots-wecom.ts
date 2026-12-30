// Host RPC methods for local WeCom setup: state, connect with a Bot ID and Secret, retry, disconnect.
import {
  BOT_WECOM_OFF,
  type ConnectorWeComConnectResult,
  type ConnectorWeComBotStatus,
  type ConnectorWeComResult,
  type ConnectorWeComState
} from '#shared/connector-bot-wecom-contract'
import {
  BotWeComBot,
  BotWeComConnect,
  BotWeComState
} from '#shared/rpc-contract/bots-connector-setup-params'
import {
  connectAndSaveWecomBot,
  retryWecomBot,
  serializeWecomConnect,
  wecomConnectRefusal
} from '../../../../../wecom/wecom-setup-service'
import {
  WeComCredentialStore,
  type WeComBotCredentialInput
} from '../../../../../wecom/wecom-credential-store'
import type { WeComHostService } from '../../../../../wecom/wecom-host-service'
import { wecomConnectorOn } from '../../../../../wecom/wecom-switch'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import {
  botShareScopeOf,
  holdToSharedAgent,
  requireStillFullAccess
} from '../../../../../bots/team-share/bot-share-chats'
import { botShareLocalConnectorAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import { defineMethod, type RpcContext } from '../../../core'

const ok = <T>(value: T): ConnectorWeComResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorWeComResult<T> => ({ ok: false, error })

/** A teammate sees the shared bot's state but never the code that claims its owner. */
const withoutPairingCode = (bot: ConnectorWeComBotStatus): ConnectorWeComBotStatus => {
  const { pairingCode: _pairingCode, ...state } = bot
  return state
}

/** Only the owner may pair, so a teammate's setup and retry answers never carry the code. */
const teammateAnswer = <T>(
  answer: { ok: true; value: T } | { ok: false; error: string }
): { ok: true; value: T } | { ok: false; error: string } => {
  const filtered = botShareLocalConnectorAnswer(answer)
  if (!filtered.ok || typeof filtered.value !== 'object' || filtered.value === null) {
    return filtered
  }
  const value: T & { pairingCode?: string; bot?: ConnectorWeComBotStatus } = {
    ...filtered.value
  }
  delete value.pairingCode
  if (value.bot) {
    value.bot = withoutPairingCode(value.bot)
  }
  return { ok: true, value }
}

const wecomRpc = createLocalConnectorRpc<RpcContext, WeComHostService, WeComBotCredentialInput>({
  offError: BOT_WECOM_OFF,
  isEnabled: wecomConnectorOn,
  getHost: (ctx) => ctx.runtime.parts.bots.wecomHost,
  getLifecycle: (ctx) => ctx.runtime.parts.bots.wecomHostLifecycle,
  isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
  teammateAnswer,
  overwriteCredentials: (filePath, cred) =>
    new WeComCredentialStore(filePath).overwriteWithBot(cred)
})

export const BOT_WECOM_METHODS = [
  defineMethod({
    name: 'bots.wecom.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComState,
    handler: ({ botId }, ctx): Promise<ConnectorWeComResult<ConnectorWeComState>> => {
      const scope = botShareScopeOf(ctx)
      holdToSharedAgent(ctx, botId)
      return wecomRpc.readState(
        ctx,
        async (host) => ({
          bots: (await host.listBotStates(scope ? scope.botId : botId)).map((bot) =>
            // Only the shared agent's owner may finish its pairing.
            scope ? withoutPairingCode(bot) : bot
          )
        }),
        { bots: [] }
      )
    }
  }),
  defineMethod({
    name: 'bots.wecom.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComConnect,
    handler: (params, ctx): Promise<ConnectorWeComResult<ConnectorWeComConnectResult>> =>
      serializeWecomConnect(params.wecomBotId, () =>
        wecomRpc.withSetupHost(ctx, async (host, recovery) => {
          // Before the Secret is saved: a failed record update would orphan it, and a Bot ID another
          // bot holds would silently re-point it. The lock keeps the second call's check honest.
          const refusal = wecomConnectRefusal(ctx.runtime.parts.bots.records.list(), params)
          return refusal
            ? fail(refusal)
            : ok(
                await connectAndSaveWecomBot(host, params, recovery, () =>
                  requireStillFullAccess(ctx)
                )
              )
        })
      )
  }),
  defineMethod({
    name: 'bots.wecom.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComBot,
    handler: (
      { botId, wecomBotId },
      ctx
    ): Promise<ConnectorWeComResult<ConnectorWeComConnectResult>> =>
      serializeWecomConnect(wecomBotId, () =>
        wecomRpc.withHost(ctx, async (host) => {
          const stored = await host.credentialStore.getBot(wecomBotId)
          if (!stored || stored.botId !== botId) {
            return fail('bot_not_found')
          }
          return ok(await retryWecomBot(host, wecomBotId))
        })
      )
  }),
  defineMethod({
    name: 'bots.wecom.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotWeComBot,
    handler: ({ botId, wecomBotId }, ctx): Promise<ConnectorWeComResult<undefined>> =>
      serializeWecomConnect(wecomBotId, () =>
        wecomRpc.withHost(ctx, async (host) => {
          const stored = await host.credentialStore.getBot(wecomBotId)
          if (stored && stored.botId !== botId) {
            return fail('bot_not_found')
          }
          await host.disconnectBot(wecomBotId, { deleteCredentials: true })
          await ctx.runtime.parts.bots.records
            .update(botId, (saved) => ({
              wecomBots: (saved.wecomBots ?? []).filter((link) => link.wecomBotId !== wecomBotId),
              members: saved.members.filter(
                (m) => !(m.source === 'wecom' && m.workspaceId === wecomBotId)
              )
            }))
            .catch((error: unknown) => {
              if (!(error instanceof Error && error.message === 'bot_not_found')) {
                throw error
              }
            })
          return ok(undefined)
        })
      )
  })
]
