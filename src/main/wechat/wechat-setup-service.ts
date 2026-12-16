// Setup for a WeChat iLink bot: validate the pasted token, probe it, save credentials,
// update the bot record and start the poller.
import type { Bot } from '../../shared/bot-types'
import { botWechatBots } from '../../shared/bot-types'
import {
  BOT_WECHAT_LINK_LIMIT,
  extractWechatBotIdFromToken,
  isValidWechatBotToken
} from '../../shared/connector-bot-wechat-contract'
import type { WechatHostService } from './wechat-host-service'
import { WECHAT_ILINK_BASE_URL, WechatApiClient, WechatApiError } from './wechat-api-client'
import type { WechatBotCredentialInput } from './wechat-credential-store'
import type { LocalConnectorSetupRecovery } from '../connector-cloud/local-connector-host-rpc'

export type UpdateBotFn = (botId: string, updater: (bot: Bot) => Bot) => Promise<Bot>

export type WechatConnectResult =
  | { status: 'connected'; wechatBotId: string; ownerUserId: string; ownerName?: string }
  | { status: 'auth_error'; error: string }
  | { status: 'failed'; error: string }

export type WechatConnectParams = {
  botId: string
  token: string
  ownerUserId: string
  ownerName?: string
  replaceWechatBotId?: string
}

/** The credential a connect writes, so a recovery can start the host from it alone. */
export function wechatCredentialInput(params: WechatConnectParams, wechatBotId: string) {
  return {
    wechatBotId,
    token: params.token.trim(),
    botId: params.botId,
    ownerUserId: params.ownerUserId,
    ...(params.ownerName ? { ownerName: params.ownerName } : {}),
    baseUrl: WECHAT_ILINK_BASE_URL
  } satisfies WechatBotCredentialInput
}

export async function connectWechatBot(
  initialHost: WechatHostService | null,
  updateBot: UpdateBotFn,
  allBots: readonly Bot[],
  params: WechatConnectParams,
  recovery?: LocalConnectorSetupRecovery<WechatHostService, WechatBotCredentialInput>
): Promise<WechatConnectResult> {
  const token = params.token.trim()
  if (!isValidWechatBotToken(token)) {
    return { status: 'auth_error', error: 'invalid_token_shape' }
  }
  const wechatBotId = extractWechatBotIdFromToken(token)
  if (!wechatBotId) {
    return { status: 'auth_error', error: 'invalid_token_shape' }
  }

  const bot = allBots.find((b) => b.id === params.botId)
  if (!bot) {
    return { status: 'failed', error: 'bot_not_found' }
  }

  // Check replacement target exists and is owned by this bot.
  if (params.replaceWechatBotId) {
    const existing = botWechatBots(bot).find((wx) => wx.wechatBotId === params.replaceWechatBotId)
    if (!existing) {
      return { status: 'failed', error: 'wechat_bot_not_found' }
    }
  }

  // A bot holds at most BOT_MAX_CONNECTOR_WORKSPACES WeChat bots.
  const existingCount = botWechatBots(bot).length
  if (!params.replaceWechatBotId && existingCount >= 8) {
    return { status: 'failed', error: BOT_WECHAT_LINK_LIMIT }
  }

  // Soft probe: a fresh token has no live session yet, so getupdates answers errcode -14 or holds
  // the 35s long poll past this 10s window. Only a clear 401 rejects; everything else binds and lets
  // the poller own liveness, the way the openclaw bridge connects straight to monitoring.
  const client = new WechatApiClient({ token })
  try {
    await client.getUpdates('', { timeoutMs: 10_000 })
  } catch (error) {
    if (error instanceof WechatApiError && error.httpStatus === 401) {
      return { status: 'auth_error', error: 'token_rejected' }
    }
  }

  const credInput = wechatCredentialInput(params, wechatBotId)
  if (!initialHost && !recovery) {
    return { status: 'failed', error: 'wechat_off' }
  }
  // Cancellation is checked before the credential write; once it is stored, finish linking so
  // the credentials cannot be left orphaned.
  const host = initialHost ?? (await recovery!.overwriteAndStart(credInput))
  const saved = await host.credentialStore.saveBot(credInput)

  // Update the bot record: add or replace the wechatBots entry.
  await updateBot(params.botId, (saved) => ({
    ...saved,
    wechatBots: [
      ...botWechatBots(saved).filter((wx) =>
        params.replaceWechatBotId ? wx.wechatBotId !== params.replaceWechatBotId : true
      ),
      {
        wechatBotId,
        ownerUserId: params.ownerUserId,
        ...(params.ownerName ? { ownerName: params.ownerName } : {})
      }
    ]
  }))

  // Start the poller.
  await host.connectBotWithRetry(saved)

  return {
    status: 'connected',
    wechatBotId,
    ownerUserId: params.ownerUserId,
    ...(params.ownerName ? { ownerName: params.ownerName } : {})
  }
}
