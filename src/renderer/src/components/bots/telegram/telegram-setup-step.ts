// Pure state machine and countdown helpers for Telegram setup: one-tap Managed Bots or a pasted token.
import {
  BOT_TELEGRAM_NOT_CONNECTED,
  BOT_TELEGRAM_TOKEN_REJECTED,
  type ConnectorTelegramBotStatus,
  type ConnectorTelegramClaimResult,
  type ConnectorTelegramPairingPollResult,
  type ConnectorTelegramPairingStartResult
} from '../../../../../shared/connector-bot-telegram-contract'

export const TELEGRAM_COUNTDOWN_THRESHOLD_MS = 120_000

export type TelegramSetupStep =
  | {
      kind: 'qr'
      pairing: ConnectorTelegramPairingStartResult | null
      expired: boolean
      error: string | null
    }
  | {
      kind: 'webhook_conflict'
      pairingId: string
      webhookUrl: string
      error: string | null
    }
  | { kind: 'token'; error: string | null }
  /** Connected by token: waits for the owner to send `code` to the bot. */
  | { kind: 'claim'; bot: ConnectorTelegramBotStatus; code: string; error: string | null }
  | {
      kind: 'connected'
      bot: ConnectorTelegramBotStatus
      error: string | null
    }

export type TelegramSetupAction =
  | { type: 'reset' }
  | { type: 'pairing_started'; pairing: ConnectorTelegramPairingStartResult }
  | { type: 'expires_updated'; expiresAt: number }
  | { type: 'clear_error' }
  | { type: 'expired' }
  | { type: 'webhook_conflict'; pairingId: string; webhookUrl: string }
  | { type: 'connected'; bot: ConnectorTelegramBotStatus }
  | { type: 'show_token' }
  | { type: 'claim'; bot: ConnectorTelegramBotStatus; code: string }
  | { type: 'error'; error: string }

export const INITIAL_TELEGRAM_SETUP_STEP: TelegramSetupStep = {
  kind: 'qr',
  pairing: null,
  expired: false,
  error: null
}

export function reduceTelegramSetupStep(
  step: TelegramSetupStep,
  action: TelegramSetupAction
): TelegramSetupStep {
  switch (action.type) {
    case 'reset':
      return INITIAL_TELEGRAM_SETUP_STEP
    case 'pairing_started':
      return { kind: 'qr', pairing: action.pairing, expired: false, error: null }
    case 'expires_updated':
      return step.kind === 'qr' && step.pairing
        ? { ...step, pairing: { ...step.pairing, expiresAt: action.expiresAt } }
        : step
    case 'clear_error':
      return { ...step, error: null }
    case 'expired':
      return step.kind === 'qr' ? { ...step, expired: true, error: null } : step
    case 'webhook_conflict':
      return {
        kind: 'webhook_conflict',
        pairingId: action.pairingId,
        webhookUrl: action.webhookUrl,
        error: null
      }
    case 'connected':
      return { kind: 'connected', bot: action.bot, error: null }
    case 'show_token':
      return { kind: 'token', error: null }
    case 'claim':
      return { kind: 'claim', bot: action.bot, code: action.code, error: null }
    case 'error':
      return { ...step, error: action.error }
  }
}

export function formatTelegramCountdown(remainingMs: number): string | null {
  if (remainingMs <= 0 || remainingMs >= TELEGRAM_COUNTDOWN_THRESHOLD_MS) {
    return null
  }
  const totalSec = Math.ceil(remainingMs / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = String(totalSec % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

export function formatTelegramOwnerLabel(bot: {
  ownerName?: string
  ownerUsername?: string
}): string {
  const handle = bot.ownerUsername ? `@${bot.ownerUsername.replace(/^@+/, '')}` : ''
  const name = bot.ownerName?.trim() ?? ''
  if (name && handle) {
    return `${name} (${handle})`
  }
  return name || handle || 'Telegram'
}

export function telegramBotOpenUrl(botUsername: string): string {
  return `https://t.me/${encodeURIComponent(botUsername.replace(/^@+/, ''))}`
}

export type TelegramPollLoopResult =
  | { ok: true; value: ConnectorTelegramPairingPollResult }
  | { ok: false; error: string }

const POLL_NETWORK_ERR = 'network_error'

export function startTelegramPairingPollLoop(options: {
  intervalMs: number
  poll: () => Promise<TelegramPollLoopResult>
  onResult: (res: TelegramPollLoopResult) => void
}): () => void {
  let alive = true
  let timer: ReturnType<typeof setTimeout> | null = null
  const next = (): void => {
    timer = alive ? setTimeout(() => void run(), options.intervalMs) : null
  }
  const run = async (): Promise<void> => {
    timer = null
    const res = await options.poll().catch(() => ({ ok: false as const, error: POLL_NETWORK_ERR }))
    // A connection that completed after the loop stopped (expiry, close) is still real.
    if (!alive && !(res.ok && res.value.status === 'connected')) {
      return
    }
    options.onResult(res)
    if (res.ok && res.value.status === 'pending') {
      next()
    }
  }
  next()
  return () => {
    alive = false
    if (timer) {
      clearTimeout(timer)
    }
  }
}

/** Only a token Telegram rejected waits for an edit; any other error can be sent again as is. */
export function telegramTokenNeedsEdit(error: string | null): boolean {
  return error === BOT_TELEGRAM_TOKEN_REJECTED
}

/** A token connect that finished after its screen was left: the unclaimed bot it left behind. */
export function telegramTokenConnectLeftover(
  res: { ok: true; value: ConnectorTelegramClaimResult } | { ok: false; error: string }
): string | null {
  return res.ok && res.value.status === 'pending' ? res.value.bot.telegramBotId : null
}

/** The claim poll found the bot gone from its host: that code can never finish, unlike a dropped call. */
export function telegramClaimGone(res: { ok: boolean; error?: string } | null): boolean {
  return res?.ok === false && res.error === BOT_TELEGRAM_NOT_CONNECTED
}
