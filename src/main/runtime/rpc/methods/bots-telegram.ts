// Host RPC methods for Telegram one-tap Managed Bots setup, pasted tokens, privacy check, people lookup & disconnect.
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  BOT_TELEGRAM_OFF,
  type ConnectorTelegramClaimResult
} from '../../../../shared/connector-bot-telegram-contract'
import {
  BotTelegramConnectToken,
  BotTelegramDisconnect,
  BotTelegramId,
  BotTelegramPairingId,
  BotTelegramPeople,
  BotTelegramStartPairing
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../../../shared/connectors/local-connector-host-contract'
import {
  resolveLocalConnectorHost,
  runLocalHostMethod,
  runLocalSetupMethod,
  runWithRecoverableLocalHost
} from '../../../connector-cloud/local-connector-host-rpc'
import { buildTelegramDiagnosticsBundle } from '../../../telegram/telegram-diagnostics'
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
import {
  connectTelegramWithToken,
  telegramClaimState
} from '../../../telegram/telegram-token-connect'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

type TelegramRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
const ok = <T>(value: T): TelegramRpcResult<T> => ({ ok: true, value })
const fail = <T>(error: string): TelegramRpcResult<T> => ({ ok: false, error })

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

function telegramAccessor(ctx: RpcContext) {
  return {
    offError: BOT_TELEGRAM_OFF,
    getHost: () => ctx.runtime.telegramHost,
    lifecycle: ctx.runtime.telegramHostLifecycle
  }
}

const withHost = <T>(
  ctx: RpcContext,
  run: (host: TelegramHostService) => Promise<TelegramRpcResult<T>>
): Promise<TelegramRpcResult<T>> => runLocalHostMethod(telegramAccessor(ctx), run)

const withSetupHost = <T>(
  ctx: RpcContext,
  run: () => Promise<TelegramRpcResult<T>>
): Promise<TelegramRpcResult<T>> => runLocalSetupMethod(telegramAccessor(ctx), run)

export const BOT_TELEGRAM_METHODS = [
  defineMethod({
    name: 'bots.telegram.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_p, ctx) => {
      const resolved = await resolveLocalConnectorHost(telegramAccessor(ctx), {
        ifConfigured: true
      })
      if (!resolved.ok) {
        return resolved
      }
      if (resolved.status === 'idle') {
        return ok({ bots: [] })
      }
      if (resolved.status !== 'ready') {
        return fail(LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE)
      }
      return ok({ bots: resolved.host.listBotStatuses() })
    }
  }),
  defineMethod({
    name: 'bots.telegram.startPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramStartPairing,
    handler: ({ botId, replaceTelegramBotId }, ctx) =>
      withSetupHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((e) => e.id === botId)
        return bot
          ? startTelegramPairing(pairingClient(ctx), bot, replaceTelegramBotId)
          : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.telegram.pollPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      runWithRecoverableLocalHost(
        telegramAccessor(ctx),
        async (host, recovering) => {
          const polled = await pollTelegramPairing({
            pairingClient: pairingClient(ctx),
            host,
            updateBot: updateBot(ctx),
            pairingId,
            ...(recovering ? { replaceUnreadable: true, deferActivate: true } : {})
          })
          return {
            recovered: recovering && polled.status === 'connected',
            result: ok(polled)
          }
        },
        async (host, result) => {
          if (result.ok && result.value.status === 'connected') {
            const live = host.getCredential(result.value.bot.telegramBotId)
            return ok({
              status: 'connected' as const,
              bot: live ? host.toStatus(live) : result.value.bot
            })
          }
          return result
        }
      )
  }),
  defineMethod({
    name: 'bots.telegram.cancelPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      withSetupHost(ctx, async () => {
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
      runWithRecoverableLocalHost(
        telegramAccessor(ctx),
        async (host, recovering) => {
          const finished = await clearWebhookAndFinishPairing({
            host,
            updateBot: updateBot(ctx),
            pairingId,
            ...(recovering ? { replaceUnreadable: true, deferActivate: true } : {})
          })
          return {
            recovered: recovering && finished.status === 'connected',
            result: ok(finished)
          }
        },
        async (host, result) => {
          if (result.ok && result.value.status === 'connected') {
            const live = host.getCredential(result.value.bot.telegramBotId)
            return ok({
              status: 'connected' as const,
              bot: live ? host.toStatus(live) : result.value.bot
            })
          }
          return result
        }
      )
  }),
  defineMethod({
    name: 'bots.telegram.connectToken',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramConnectToken,
    handler: ({ botId, token, replaceTelegramBotId }, ctx) =>
      runWithRecoverableLocalHost<TelegramHostService, ConnectorTelegramClaimResult>(
        telegramAccessor(ctx),
        async (host, recovering) => {
          const bot = ctx.runtime.bots.list().find((e) => e.id === botId)
          if (!bot) {
            return { recovered: false, result: fail('bot_not_found') }
          }
          const result = await connectTelegramWithToken({
            host,
            updateBot: updateBot(ctx),
            bot,
            token,
            replaceTelegramBotId,
            ...(recovering ? { replaceUnreadable: true, deferActivate: true } : {})
          })
          return { recovered: recovering && result.ok, result }
        },
        async (host, result) =>
          result.ok ? telegramClaimState(host, result.value.bot.telegramBotId) : result
      )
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
