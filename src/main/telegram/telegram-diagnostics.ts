// Strict allowlisted diagnostics export for Telegram: zero tokens, chat IDs, usernames, or message bodies.
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { TelegramPollState } from '../../shared/connector-bot-telegram-contract'
import { redactTelegramTokenFromText } from './telegram-api-types'
import type { TelegramBotCredential } from './telegram-credential-store'
import type {
  TelegramPollerDiagnosticsSnapshot,
  TelegramSanitizedApiError,
  TelegramStateTransition
} from './telegram-poller'

export type TelegramDiagnosticsBundle = {
  schemaVersion: 1
  generatedAt: string
  platform: string
  arch: string
  orcaVersion: string
  maskedBotId: string
  pollState: TelegramPollState
  canReadAllGroupMessages: boolean | null
  canJoinGroups: boolean | null
  hasTopicsEnabled: boolean | null
  pollingConflict: boolean
  lastErrorKind: string | null
  recentTransitions: TelegramStateTransition[]
  recentApiErrors: TelegramSanitizedApiError[]
}

export function maskTelegramBotId(telegramBotId: string): string {
  const digits = telegramBotId.replace(/\D/g, '')
  if (digits.length <= 3) {
    return '***'
  }
  return `***${digits.slice(-3)}`
}

function sanitizeShortText(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined
  }
  return sliceAtCodeUnitLimit(
    redactTelegramTokenFromText(raw)
      .replace(/\b\d{5,15}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
      .replace(/@[a-zA-Z0-9_]{3,}/g, '@<redacted>')
      .replace(/-?\d{6,}/g, '<id>'),
    120
  )
}

export function buildTelegramDiagnosticsBundle(params: {
  telegramBotId: string
  credential: TelegramBotCredential | null
  poller: TelegramPollerDiagnosticsSnapshot | null
  orcaVersion?: string
  /** False for a teammate: the words of an error may name the owner's files or network. */
  withErrorText?: boolean
  now?: Date
}): TelegramDiagnosticsBundle {
  const { credential, poller, withErrorText = true } = params
  return {
    schemaVersion: 1,
    generatedAt: (params.now ?? new Date()).toISOString(),
    platform: process.platform,
    arch: process.arch,
    orcaVersion: params.orcaVersion ?? process.env.npm_package_version ?? 'unknown',
    maskedBotId: maskTelegramBotId(params.telegramBotId),
    pollState: poller?.pollState ?? 'disconnected',
    canReadAllGroupMessages: credential?.canReadAllGroupMessages ?? null,
    canJoinGroups: credential?.canJoinGroups ?? null,
    hasTopicsEnabled: credential?.hasTopicsEnabled ?? null,
    pollingConflict: poller?.pollState === 'conflict',
    lastErrorKind: (withErrorText && sanitizeShortText(poller?.lastError)) || null,
    recentTransitions: (poller?.transitions ?? []).slice(-20).map((t) => ({
      at: t.at,
      from: t.from,
      to: t.to,
      ...(withErrorText && t.reason ? { reason: sanitizeShortText(t.reason) } : {})
    })),
    recentApiErrors: (poller?.apiErrors ?? []).slice(-20).map((e) => ({
      at: e.at,
      method: e.method,
      httpStatus: e.httpStatus,
      ...(e.errorCode !== undefined ? { errorCode: e.errorCode } : {}),
      kind: e.kind
    }))
  }
}
