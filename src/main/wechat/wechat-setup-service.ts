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
import {
  WECHAT_ILINK_BASE_URL,
  WechatApiClient,
  WechatApiError,
  isOfficialWechatHostUrl
} from './wechat-api-client'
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
  /** The host a confirmed QR bind returned; absent falls back to the default gateway. */
  baseUrl?: string
  /** Set when a QR session can still be cancelled: checked before the first credential write. */
  signal?: AbortSignal
}

/** The credential a connect writes, so a recovery can start the host from it alone. */
export function wechatCredentialInput(params: WechatConnectParams, wechatBotId: string) {
  return {
    wechatBotId,
    token: params.token.trim(),
    botId: params.botId,
    ownerUserId: params.ownerUserId,
    ...(params.ownerName ? { ownerName: params.ownerName } : {}),
    // A gateway-supplied baseurl becomes the bearer destination: adopt it only on the official
    // WeChat hosts, else keep the published gateway.
    baseUrl:
      params.baseUrl && isOfficialWechatHostUrl(params.baseUrl)
        ? params.baseUrl
        : WECHAT_ILINK_BASE_URL
  } satisfies WechatBotCredentialInput
}

/** Two concurrent setups for one fresh account must not both pass the ownership check: the whole
 *  check-then-write sequence runs as one chain. */
let setupChain: Promise<unknown> = Promise.resolve()

/** Thrown inside the serialized bot update when the link cap fails against current state. */
class WechatLinkLimitError extends Error {}

/** Thrown when a replacement target is gone from the record by the time the update runs. */
class WechatReplacementMissingError extends Error {}

export async function connectWechatBot(
  initialHost: WechatHostService | null,
  updateBot: UpdateBotFn,
  allBots: readonly Bot[],
  params: WechatConnectParams,
  recovery?: LocalConnectorSetupRecovery<WechatHostService, WechatBotCredentialInput>
): Promise<WechatConnectResult> {
  const run = setupChain.then(() =>
    connectWechatBotOnce(initialHost, updateBot, allBots, params, recovery)
  )
  setupChain = run.catch(() => undefined)
  return run
}

async function connectWechatBotOnce(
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

  // One iLink account belongs to one bot: an account already linked to another bot is refused
  // here, so the other bot's binding cannot be orphaned by an overwrite.
  const prior = initialHost ? await initialHost.credentialStore.getBot(wechatBotId) : null
  if (prior && prior.botId !== params.botId) {
    return { status: 'failed', error: 'wechat_bot_owned' }
  }
  // Recovery has no host to read the credential from, so the account is also looked for in the
  // other bot records: a recover onto a different bot must not leave the previous claim behind.
  if (
    allBots.some(
      (b) => b.id !== params.botId && botWechatBots(b).some((wx) => wx.wechatBotId === wechatBotId)
    )
  ) {
    return { status: 'failed', error: 'wechat_bot_owned' }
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
  // A cancel that landed while the probe ran stops the link before any credential is written;
  // once written, the link finishes so the credential is never orphaned.
  if (params.signal?.aborted) {
    return { status: 'failed', error: 'cancelled' }
  }
  const host = initialHost ?? (await recovery!.overwriteAndStart(credInput))
  // Two recoveries queued before either commits can both see a null host; the recovered store
  // is the fresh source of truth, so the second must not save over the first's binding.
  if (!initialHost) {
    const recovered = await host.credentialStore.getBot(wechatBotId)
    if (recovered && recovered.botId !== params.botId) {
      return { status: 'failed', error: 'wechat_bot_owned' }
    }
  }
  const saved = await host.credentialStore.saveBot(credInput)

  // Update the bot record: add or replace the wechatBots entry.
  try {
    await updateBot(params.botId, (saved) => {
      // Drop the replaced account and any prior link of this same account, so one account
      // leaves at most one binding across bot records.
      const kept = botWechatBots(saved).filter(
        (wx) => wx.wechatBotId !== wechatBotId && wx.wechatBotId !== params.replaceWechatBotId
      )
      // A replacement target that another queued request already removed must fail here rather
      // than append a second link for the same old account.
      if (
        params.replaceWechatBotId &&
        !botWechatBots(saved).some((wx) => wx.wechatBotId === params.replaceWechatBotId)
      ) {
        throw new WechatReplacementMissingError()
      }
      // The cap is rechecked against the current record inside the serialized write: two queued
      // setups can both pass the early snapshot check, but only one may append to this bot.
      if (!params.replaceWechatBotId && kept.length >= 8) {
        throw new WechatLinkLimitError()
      }
      return {
        ...saved,
        wechatBots: [
          ...kept,
          {
            wechatBotId,
            ownerUserId: params.ownerUserId,
            ...(params.ownerName ? { ownerName: params.ownerName } : {})
          }
        ]
      }
    })
  } catch (error) {
    // The bot update failed (e.g. the bot was deleted mid-setup): roll the credential back so a
    // failed link leaves no orphan, and a replacement keeps the credential it had before.
    await (
      prior ? host.credentialStore.saveBot(prior) : host.credentialStore.deleteBot(wechatBotId)
    ).catch(() => undefined)
    // Recovery started the host with the new credential before the record committed; tearing
    // its memory down keeps a refused update from leaving the replacement credential polling.
    if (!initialHost) {
      await host.disconnectBot(wechatBotId).catch(() => undefined)
    }
    return {
      status: 'failed',
      error:
        error instanceof WechatLinkLimitError
          ? BOT_WECHAT_LINK_LIMIT
          : error instanceof WechatReplacementMissingError
            ? 'wechat_bot_not_found'
            : 'bot_update_failed'
    }
  }

  // A replacement revokes the old account's live outbound authority before the new one starts:
  // inbound admission alone would let the old client keep sending owed replies.
  if (params.replaceWechatBotId && params.replaceWechatBotId !== wechatBotId) {
    await host.disconnectBot(params.replaceWechatBotId)
  }

  // Start the poller; a concurrent disconnect can revoke the binding after the record write, and
  // then setup must not claim a connected account.
  const connected = await host.connectBotWithRetry(saved)
  if (!connected) {
    return { status: 'failed', error: 'not_connected' }
  }

  return {
    status: 'connected',
    wechatBotId,
    ownerUserId: params.ownerUserId,
    ...(params.ownerName ? { ownerName: params.ownerName } : {})
  }
}
