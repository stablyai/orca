// Host RPC methods for Telegram one-tap Managed Bots setup, pasted tokens, privacy check, people lookup & disconnect.
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import {
  BotTelegramConnectToken,
  BotTelegramDisconnect,
  BotTelegramId,
  BotTelegramPairingId,
  BotTelegramPeople,
  BotTelegramSend,
  BotTelegramStartPairing
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { diagnosticsJson, resolveOrcaVersion } from '../../../connector-cloud/connector-diagnostics'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import {
  TelegramCredentialStore,
  type TelegramBotCredential
} from '../../../telegram/telegram-credential-store'
import { buildTelegramDiagnosticsBundle } from '../../../telegram/telegram-diagnostics'
import { sendTelegramDirectMessage } from '../../../telegram/telegram-direct-send'
import type { TelegramHostService } from '../../../telegram/telegram-host-service'
import { createTelegramPairingClient } from '../../../telegram/telegram-pairing-client'
import {
  cancelTelegramPairing,
  checkTelegramPrivacy,
  clearWebhookAndFinishPairing,
  disconnectTelegramBot,
  listTelegramCandidatePeople,
  pollTelegramPairing,
  startTelegramPairing
} from '../../../telegram/telegram-setup-service'
import { telegramConnectorOn } from '../../../telegram/telegram-switch'
import {
  connectTelegramWithToken,
  telegramClaimState
} from '../../../telegram/telegram-token-connect'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../core'
import { defineMethod, InvalidArgumentError } from '../core'

type TelegramRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
const ok = <T>(value: T): TelegramRpcResult<T> => ({ ok: true, value })
const fail = <T>(error: string): TelegramRpcResult<T> => ({ ok: false, error })

const updateBot =
  (ctx: RpcContext) => (id: string, u: Parameters<typeof ctx.runtime.bots.update>[1]) =>
    ctx.runtime.bots.update(id, u)
const pairingClient = (ctx: RpcContext) =>
  createTelegramPairingClient({ cloud: () => ctx.runtime.getConnectorCloud() })

const telegramRpc = createLocalConnectorRpc<RpcContext, TelegramHostService, TelegramBotCredential>(
  {
    offError: BOT_TELEGRAM_OFF,
    isEnabled: telegramConnectorOn,
    getHost: (ctx) => ctx.runtime.telegramHost,
    getLifecycle: (ctx) => ctx.runtime.telegramHostLifecycle,
    overwriteCredentials: (filePath, cred) =>
      new TelegramCredentialStore(filePath).overwriteWithBot(cred)
  }
)

export const BOT_TELEGRAM_METHODS = [
  defineMethod({
    name: 'bots.telegram.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_p, ctx) =>
      telegramRpc.readState(ctx, (host) => ({ bots: host.listBotStatuses() }), { bots: [] })
  }),
  defineMethod({
    name: 'bots.telegram.startPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramStartPairing,
    handler: ({ botId, replaceTelegramBotId, profilePhotoJpeg }, ctx) =>
      telegramRpc.withSetupHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((e) => e.id === botId)
        const account = ctx.runtime.getConnectorCloud()?.knownAccount?.()
        return bot
          ? startTelegramPairing(pairingClient(ctx), bot, replaceTelegramBotId, undefined, {
              account,
              profilePhotoJpeg
            })
          : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.telegram.pollPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      telegramRpc.withSetupHost(ctx, async (host, recovery) =>
        ok(
          await pollTelegramPairing({
            pairingClient: pairingClient(ctx),
            host: host ?? recovery!.overwriteAndStart,
            updateBot: updateBot(ctx),
            pairingId,
            apiBaseUrl: ctx.runtime.telegramHostLifecycle?.endpointOverride,
            getCurrentAccount: () => ctx.runtime.getConnectorCloud()?.knownAccount?.()
          })
        )
      )
  }),
  defineMethod({
    name: 'bots.telegram.cancelPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      telegramRpc.withSetupHost(ctx, async () => {
        cancelTelegramPairing(pairingId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.telegram.clearWebhookAndConnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      telegramRpc.withSetupHost(ctx, async (host, recovery) =>
        ok(
          await clearWebhookAndFinishPairing({
            host: host ?? recovery!.overwriteAndStart,
            updateBot: updateBot(ctx),
            pairingId,
            apiBaseUrl: ctx.runtime.telegramHostLifecycle?.endpointOverride
          })
        )
      )
  }),
  defineMethod({
    name: 'bots.telegram.connectToken',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramConnectToken,
    handler: ({ botId, token, replaceTelegramBotId }, ctx) =>
      telegramRpc.withSetupHost(ctx, async (host, recovery) => {
        const bots = ctx.runtime.bots.list()
        const bot = bots.find((e) => e.id === botId)
        return bot
          ? connectTelegramWithToken({
              host: host ?? recovery!.overwriteAndStart,
              allBots: bots,
              updateBot: updateBot(ctx),
              bot,
              token,
              replaceTelegramBotId,
              apiBaseUrl: ctx.runtime.telegramHostLifecycle?.endpointOverride
            })
          : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.telegram.claimState',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      telegramRpc.withHost(ctx, async (host) => telegramClaimState(host, telegramBotId))
  }),
  defineMethod({
    name: 'bots.telegram.checkPrivacy',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      telegramRpc.withHost(ctx, async (host) => ok(await checkTelegramPrivacy(host, telegramBotId)))
  }),
  defineMethod({
    name: 'bots.telegram.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      telegramRpc.withHost(ctx, async (host) =>
        host.retryPoller(telegramBotId) ? ok(undefined) : fail('not_connected')
      )
  }),
  defineMethod({
    name: 'bots.telegram.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPeople,
    handler: ({ telegramBotId, query }, ctx) =>
      telegramRpc.withHost(ctx, async (host) =>
        ok(await listTelegramCandidatePeople(host, telegramBotId, query))
      )
  }),
  defineMethod({
    name: 'bots.telegram.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramDisconnect,
    handler: ({ botId, telegramBotId }, ctx) =>
      telegramRpc.withHost(ctx, async (host) => {
        await disconnectTelegramBot(host, updateBot(ctx), botId, telegramBotId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.telegram.send',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramSend,
    handler: (params, ctx) =>
      telegramRpc.withHost(ctx, async (host) => {
        const caller = sessionCallerOf(ctx.orchestrationCaller)
        const bot = caller ? botOfHomeWorkspace(ctx.runtime.bots.list(), caller.workspaceId) : null
        if (!bot) {
          throw new InvalidArgumentError("Run this from a bot's chat on its host.")
        }
        if (params.botId && params.botId !== bot.id) {
          throw new InvalidArgumentError('The selected bot is not the bot for this chat.')
        }
        return sendTelegramDirectMessage({ ...params, host, bot })
      })
  }),
  defineMethod({
    name: 'bots.telegram.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      telegramRpc.withHost(ctx, async (h) => {
        const bundle = buildTelegramDiagnosticsBundle({
          telegramBotId,
          credential: h.getCredential(telegramBotId),
          poller: h.getPollerDiagnostics(telegramBotId),
          orcaVersion: resolveOrcaVersion()
        })
        return ok(diagnosticsJson(bundle))
      })
  })
] as const
