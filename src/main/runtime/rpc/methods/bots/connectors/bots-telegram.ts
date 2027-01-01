// Host RPC methods for Telegram one-tap Managed Bots setup, pasted tokens, privacy check, people lookup & disconnect.
import {
  diagnosticsJson,
  resolveOrcaVersion
} from '../../../../../connector-cloud/connector-diagnostics'
import { BOT_TELEGRAM_OFF } from '#shared/connector-bot-telegram-contract'
import {
  BotTelegramConnectToken,
  BotTelegramDisconnect,
  BotTelegramId,
  BotTelegramPairingId,
  BotTelegramPeople,
  BotTelegramStartPairing
} from '#shared/rpc-contract/bots-connector-setup-params'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  botShareLocalConnectorAnswer,
  viewedAnswer
} from '../../../../../bots/team-share/bot-share-connector-views'
import {
  botShareScopeOf,
  holdToSharedAgent,
  endSignInWithAccess,
  requireStillFullAccess
} from '../../../../../bots/team-share/bot-share-chats'
import {
  botShareScopedView,
  onlyOwnerConnects
} from '../../../../../bots/team-share/bot-share-scoped-view'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import {
  TelegramCredentialStore,
  type TelegramBotCredential
} from '../../../../../telegram/telegram-credential-store'
import { buildTelegramDiagnosticsBundle } from '../../../../../telegram/telegram-diagnostics'
import type { TelegramHostService } from '../../../../../telegram/telegram-host-service'
import { createTelegramPairingClient } from '../../../../../telegram/telegram-pairing-client'
import {
  cancelTelegramPairing,
  checkTelegramPrivacy,
  clearWebhookAndFinishPairing,
  disconnectTelegramBot,
  listTelegramCandidatePeople,
  pollTelegramPairing,
  startTelegramPairing,
  telegramPairingBotId,
  type UpdateBotFn
} from '../../../../../telegram/telegram-setup-service'
import { telegramConnectorOn } from '../../../../../telegram/telegram-switch'
import {
  connectTelegramWithToken,
  telegramClaimState
} from '../../../../../telegram/telegram-token-connect'
import type { RpcContext } from '../../../core'
import { defineMethod } from '../../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

type TelegramRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
const ok = <T>(value: T): TelegramRpcResult<T> => ({ ok: true, value })
const fail = <T>(error: string): TelegramRpcResult<T> => ({ ok: false, error })

const updateBot =
  (ctx: RpcContext) =>
  async (id: string, u: Parameters<typeof ctx.runtime.parts.bots.records.update>[1]) => {
    // Asked in its turn, as the edit is made: it may have waited.
    const { records } = ctx.runtime.parts.bots
    return await records.update(id, (saved) => {
      requireStillFullAccess(ctx)
      const scope = botShareScopeOf(ctx)
      if (scope && onlyOwnerConnects(records.shareRoles, scope)) {
        throw new Error('denied')
      }
      return typeof u === 'function' ? u(saved) : u
    })
  }
const pairingClient = (ctx: RpcContext) =>
  createTelegramPairingClient({ cloud: () => ctx.runtime.parts.bots.getConnectorCloud() })

const telegramRpc = createLocalConnectorRpc<RpcContext, TelegramHostService, TelegramBotCredential>(
  {
    offError: BOT_TELEGRAM_OFF,
    isEnabled: telegramConnectorOn,
    getHost: (ctx) => ctx.runtime.parts.bots.telegramHost,
    getLifecycle: (ctx) => ctx.runtime.parts.bots.telegramHostLifecycle,
    isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
    teammateAnswer: botShareLocalConnectorAnswer,
    overwriteCredentials: (filePath, cred) =>
      new TelegramCredentialStore(filePath).overwriteWithBot(cred)
  }
)

export const BOT_TELEGRAM_METHODS = [
  defineMethod({
    name: 'bots.telegram.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'refused', teammate: MEMBER_FILTERED },
    params: null,
    handler: async (_p, ctx): Promise<RpcResultByMethod['bots.telegram.state']> =>
      viewedAnswer(
        await telegramRpc.readState(ctx, (host) => ({ bots: host.listBotStatuses() }), {
          bots: []
        }),
        botShareScopedView(ctx)?.['bots.telegram.state']
      )
  }),
  defineMethod({
    name: 'bots.telegram.startPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramStartPairing,
    handler: (
      { botId, replaceTelegramBotId, profilePhotoJpeg },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.startPairing']> =>
      telegramRpc.withSetupHost(ctx, async () => {
        const bot = ctx.runtime.parts.bots.records.list().find((e) => e.id === botId)
        const account = ctx.runtime.parts.bots.getConnectorCloud()?.knownAccount?.()
        if (!bot) {
          return fail('bot_not_found')
        }
        const started = await startTelegramPairing(
          pairingClient(ctx),
          bot,
          replaceTelegramBotId,
          undefined,
          { account, profilePhotoJpeg }
        )
        if (started.ok) {
          const { pairingId } = started.value
          endSignInWithAccess(ctx, {
            ownerConnects: true,
            isOpen: () => telegramPairingBotId(pairingId) !== undefined,
            end: () => cancelTelegramPairing(pairingId)
          })
        }
        return started
      })
  }),
  defineMethod({
    name: 'bots.telegram.pollPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramPairingId,
    handler: async (
      { pairingId },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.pollPairing']> => {
      holdToSharedAgent(ctx, telegramPairingBotId(pairingId))
      return telegramRpc.withSetupHost(ctx, async (host, recovery) =>
        ok(
          await pollTelegramPairing({
            pairingClient: pairingClient(ctx),
            host: host ?? recovery!.overwriteAndStart,
            updateBot: updateBot(ctx),
            pairingId,
            apiBaseUrl: ctx.runtime.parts.bots.telegramHostLifecycle?.endpointOverride,
            getCurrentAccount: () => ctx.runtime.parts.bots.getConnectorCloud()?.knownAccount?.()
          })
        )
      )
    }
  }),
  defineMethod({
    name: 'bots.telegram.cancelPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramPairingId,
    handler: async (
      { pairingId },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.cancelPairing']> => {
      holdToSharedAgent(ctx, telegramPairingBotId(pairingId))
      return telegramRpc.withSetupHost(ctx, async () => {
        cancelTelegramPairing(pairingId)
        return ok(undefined)
      })
    }
  }),
  defineMethod({
    name: 'bots.telegram.clearWebhookAndConnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramPairingId,
    handler: async (
      { pairingId },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.clearWebhookAndConnect']> => {
      holdToSharedAgent(ctx, telegramPairingBotId(pairingId))
      return telegramRpc.withSetupHost(ctx, async (host, recovery) =>
        ok(
          await clearWebhookAndFinishPairing({
            host: host ?? recovery!.overwriteAndStart,
            updateBot: updateBot(ctx),
            pairingId,
            apiBaseUrl: ctx.runtime.parts.bots.telegramHostLifecycle?.endpointOverride
          })
        )
      )
    }
  }),
  defineMethod({
    name: 'bots.telegram.connectToken',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramConnectToken,
    handler: (
      { botId, token, replaceTelegramBotId },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.connectToken']> =>
      telegramRpc.withSetupHost(ctx, async (host, recovery) => {
        const bots = ctx.runtime.parts.bots.records.list()
        const bot = bots.find((e) => e.id === botId)
        return bot
          ? connectTelegramWithToken({
              host: host ?? recovery!.overwriteAndStart,
              allBots: bots,
              updateBot: updateBot(ctx),
              bot,
              token,
              replaceTelegramBotId,
              apiBaseUrl: ctx.runtime.parts.bots.telegramHostLifecycle?.endpointOverride
            })
          : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.telegram.claimState',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx): Promise<RpcResultByMethod['bots.telegram.claimState']> =>
      telegramRpc.withHost(ctx, async (host) => telegramClaimState(host, telegramBotId))
  }),
  defineMethod({
    name: 'bots.telegram.checkPrivacy',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx): Promise<RpcResultByMethod['bots.telegram.checkPrivacy']> =>
      telegramRpc.withHost(ctx, async (host) => ok(await checkTelegramPrivacy(host, telegramBotId)))
  }),
  defineMethod({
    name: 'bots.telegram.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx): Promise<RpcResultByMethod['bots.telegram.retry']> =>
      telegramRpc.withHost(ctx, async (host) =>
        host.retryPoller(telegramBotId) ? ok(undefined) : fail('not_connected')
      )
  }),
  defineMethod({
    name: 'bots.telegram.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    // Gated on bots.chat-app-people.v1; older hosts refuse it here.
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotTelegramPeople,
    handler: (
      { telegramBotId, query, apps },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.people']> =>
      telegramRpc.withHost(ctx, async (host) => {
        const { people } = await listTelegramCandidatePeople(host, telegramBotId, query)
        return ok({ people: people.filter((person) => apps || !person.app) })
      })
  }),
  defineMethod({
    name: 'bots.telegram.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramDisconnect,
    handler: (
      { botId, telegramBotId },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.disconnect']> =>
      telegramRpc.withHost(ctx, async (host) => {
        const { records } = ctx.runtime.parts.bots
        const update: UpdateBotFn = (id, u) => records.update(id, u)
        await disconnectTelegramBot(host, update, botId, telegramBotId, () =>
          requireStillFullAccess(ctx)
        )
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.telegram.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTelegramId,
    handler: (
      { telegramBotId },
      ctx
    ): Promise<RpcResultByMethod['bots.telegram.exportDiagnostics']> =>
      telegramRpc.withHost(ctx, async (h) => {
        const bundle = buildTelegramDiagnosticsBundle({
          telegramBotId,
          credential: h.getCredential(telegramBotId),
          poller: h.getPollerDiagnostics(telegramBotId),
          orcaVersion: resolveOrcaVersion(),
          withErrorText: botShareScopeOf(ctx) === null
        })
        return ok(diagnosticsJson(bundle))
      })
  })
] as const
