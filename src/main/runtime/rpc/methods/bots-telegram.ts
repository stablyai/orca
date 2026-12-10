// Host RPC methods for Telegram one-tap Managed Bots setup, privacy check, people lookup & disconnect.
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import {
  BotTelegramConnect,
  BotTelegramDisconnect,
  BotTelegramId,
  BotTelegramPairingId,
  BotTelegramPeople,
  BotTelegramSend,
  BotTelegramStartPairing
} from '../../../../shared/rpc-contract/bots-connector-setup-params'

import { buildTelegramDiagnosticsBundle } from '../../../telegram/telegram-diagnostics'
import { sendTelegramDirectMessage } from '../../../telegram/telegram-direct-send'
import type { TelegramHostService } from '../../../telegram/telegram-host-service'
import { createTelegramPairingClient } from '../../../telegram/telegram-pairing-client'
import {
  cancelTelegramPairing,
  checkTelegramPrivacy,
  clearWebhookAndFinishPairing,
  disconnectTelegramBot,
  finishTelegramConnect,
  pollTelegramPairing,
  startTelegramPairing
} from '../../../telegram/telegram-setup-service'
import { telegramConnectorOn } from '../../../telegram/telegram-switch'
import { listTelegramCandidatePeople } from '../../../telegram/telegram-candidate-people'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { ownerOnly } from './bots-caller-gates'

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

const OWNER_ONLY_REFUSAL = 'Only your owner can connect or disconnect Telegram bots.'

function botChatCaller(ctx: RpcContext) {
  const caller = sessionCallerOf(ctx.orchestrationCaller)
  return caller ? botOfHomeWorkspace(ctx.runtime.bots.list(), caller.workspaceId) : null
}

function refuseFromBotChat(ctx: RpcContext): void {
  if (botChatCaller(ctx)) {
    throw new InvalidArgumentError(OWNER_ONLY_REFUSAL)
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
    name: 'bots.telegram.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramConnect,
    handler: (params, ctx) => {
      refuseFromBotChat(ctx)
      return withHost(ctx, async (host) => {
        const bot = ctx.runtime.bots.list().find((e) => e.id === params.botId)
        if (!bot) {
          return fail('bot_not_found')
        }
        return ok(
          await finishTelegramConnect({
            host,
            updateBot: updateBot(ctx),
            input: params
          })
        )
      })
    }
  }),
  defineMethod({
    name: 'bots.telegram.send',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramSend,
    handler: (params, ctx) =>
      withHost(ctx, async (host) => {
        const sessionBot = botChatCaller(ctx)
        let bot = sessionBot
        if (!bot || (params.botId && params.botId !== bot.id)) {
          if (!params.botId) {
            throw new InvalidArgumentError("Run this from a bot's chat on its host.")
          }
          ownerOnly(ctx, 'Only your owner can send Telegram messages for another bot.')
          bot = ctx.runtime.bots.list().find((e) => e.id === params.botId) ?? null
        }
        if (!bot) {
          return fail('bot_not_found')
        }
        return sendTelegramDirectMessage({
          host,
          bot,
          telegramBotId: params.telegramBotId,
          userId: params.userId,
          text: params.text
        })
      })
  }),
  defineMethod({
    name: 'bots.telegram.startPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramStartPairing,
    handler: ({ botId }, ctx) =>
      withHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((e) => e.id === botId)
        return bot
          ? startTelegramPairing(pairingClient(ctx), botId, bot.name)
          : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.telegram.pollPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotTelegramPairingId,
    handler: ({ pairingId }, ctx) =>
      withHost(ctx, async (host) =>
        ok(
          await pollTelegramPairing({
            pairingClient: pairingClient(ctx),
            host,
            updateBot: updateBot(ctx),
            pairingId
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
    handler: ({ botId, telegramBotId }, ctx) => {
      refuseFromBotChat(ctx)
      return withHost(ctx, async (host) => {
        await disconnectTelegramBot(host, updateBot(ctx), botId, telegramBotId)
        return ok(undefined)
      })
    }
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
