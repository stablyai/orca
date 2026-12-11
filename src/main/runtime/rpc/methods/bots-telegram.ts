// Host RPC methods for Telegram one-tap Managed Bots setup, pasted tokens, privacy check, people lookup & disconnect.
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import {
  BotTelegramConnectToken,
  BotTelegramDisconnect,
  BotTelegramId,
  BotTelegramPairingId,
  BotTelegramPeople,
  BotTelegramStartPairing
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { buildTelegramDiagnosticsBundle } from '../../../telegram/telegram-diagnostics'
import type { TelegramHostService } from '../../../telegram/telegram-host-service'
import type { TelegramInitialPhotoSource } from '../../../telegram/telegram-initial-photo'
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
import {
  connectTelegramWithToken,
  telegramClaimState
} from '../../../telegram/telegram-token-connect'
import { telegramConnectorOn } from '../../../telegram/telegram-switch'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

type TelegramRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
const ok = <T>(value: T): TelegramRpcResult<T> => ({ ok: true, value })
const fail = <T>(error: string): TelegramRpcResult<T> => ({ ok: false, error })

const hasTelegramBot = (ctx: RpcContext) =>
  ctx.runtime.bots.list().some((e) => (e.telegramBots?.length ?? 0) > 0)
const updateBot =
  (ctx: RpcContext) => (id: string, u: Parameters<typeof ctx.runtime.bots.update>[1]) =>
    ctx.runtime.bots.update(id, u)
const pairingClient = (ctx: RpcContext) =>
  createTelegramPairingClient({ cloud: () => ctx.runtime.getConnectorCloud() })

function resolveOrcaVersion(): string {
  try {
    return getAppEnvironment().getVersion() || process.env.npm_package_version || 'unknown'
  } catch {
    return process.env.npm_package_version ?? 'unknown'
  }
}

async function withHost<T>(
  ctx: RpcContext,
  run: (host: TelegramHostService) => Promise<TelegramRpcResult<T>>
): Promise<TelegramRpcResult<T>> {
  const host = ctx.runtime.telegramHost ?? (await ctx.runtime.ensureTelegramHost?.()) ?? null
  return host ? run(host) : fail(BOT_TELEGRAM_OFF)
}

export const BOT_TELEGRAM_METHODS = [
  defineMethod({
    name: 'bots.telegram.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_p, ctx) => {
      if (!ctx.runtime.telegramHost && !telegramConnectorOn()) {
        return fail(BOT_TELEGRAM_OFF)
      }
      if (!ctx.runtime.telegramHost && !hasTelegramBot(ctx)) {
        return ok({ bots: [] })
      }
      return withHost(ctx, async (h) => ok({ bots: h.listBotStatuses() }))
    }
  }),
  defineMethod({
    name: 'bots.telegram.startPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramStartPairing,
    handler: ({ botId, replaceTelegramBotId }, ctx) =>
      withHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((e) => e.id === botId)
        const account = ctx.runtime.getConnectorCloud()?.knownAccount?.()
        return bot
          ? startTelegramPairing(pairingClient(ctx), bot, replaceTelegramBotId, undefined, account)
          : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.telegram.pollPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      withHost(ctx, async (host) => {
        const currentAccount = ctx.runtime.getConnectorCloud()?.knownAccount?.()
        const photoSource: TelegramInitialPhotoSource = {
          getBot: (botId) => ctx.runtime.bots.list().find((e) => e.id === botId) ?? null,
          readAvatarImage: (botId) =>
            typeof ctx.runtime.bots.readAvatarImage === 'function'
              ? ctx.runtime.bots.readAvatarImage(botId)
              : Promise.resolve(null),
          readMascotIcon: (botId) =>
            typeof ctx.runtime.bots.slackIcons?.read === 'function'
              ? ctx.runtime.bots.slackIcons.read(botId)
              : Promise.resolve(null)
        }
        return ok(
          await pollTelegramPairing({
            pairingClient: pairingClient(ctx),
            host,
            updateBot: updateBot(ctx),
            pairingId,
            photoSource,
            currentAccount
          })
        )
      })
  }),
  defineMethod({
    name: 'bots.telegram.cancelPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      withHost(ctx, async () => {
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
      withHost(ctx, async (host) =>
        ok(await clearWebhookAndFinishPairing({ host, updateBot: updateBot(ctx), pairingId }))
      )
  }),
  defineMethod({
    name: 'bots.telegram.connectToken',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramConnectToken,
    handler: ({ botId, token, replaceTelegramBotId }, ctx) =>
      withHost(ctx, async (host) => {
        const bot = ctx.runtime.bots.list().find((e) => e.id === botId)
        return bot
          ? connectTelegramWithToken({
              host,
              updateBot: updateBot(ctx),
              bot,
              token,
              replaceTelegramBotId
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
      withHost(ctx, async (host) => telegramClaimState(host, telegramBotId))
  }),
  defineMethod({
    name: 'bots.telegram.checkPrivacy',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      withHost(ctx, async (host) => ok(await checkTelegramPrivacy(host, telegramBotId)))
  }),
  defineMethod({
    name: 'bots.telegram.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      withHost(ctx, async (host) =>
        host.retryPoller(telegramBotId) ? ok(undefined) : fail('not_connected')
      )
  }),
  defineMethod({
    name: 'bots.telegram.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPeople,
    handler: ({ telegramBotId, query }, ctx) =>
      withHost(ctx, async (host) =>
        ok(await listTelegramCandidatePeople(host, telegramBotId, query))
      )
  }),
  defineMethod({
    name: 'bots.telegram.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramDisconnect,
    handler: ({ botId, telegramBotId }, ctx) =>
      withHost(ctx, async (host) => {
        await disconnectTelegramBot(host, updateBot(ctx), botId, telegramBotId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.telegram.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramId,
    handler: ({ telegramBotId }, ctx) =>
      withHost(ctx, async (h) => {
        const bundle = buildTelegramDiagnosticsBundle({
          telegramBotId,
          credential: h.getCredential(telegramBotId),
          poller: h.getPollerDiagnostics(telegramBotId),
          orcaVersion: resolveOrcaVersion()
        })
        return ok({ json: JSON.stringify(bundle, null, 2) })
      })
  })
] as const
