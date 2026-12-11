// Best-effort Group Privacy disable (Bot API 10.5 setMySettings) and sanitized host API error log.
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS, type TelegramBotApiClient } from './telegram-bot-api'
import type {
  TelegramPollerDiagnosticsSnapshot,
  TelegramSanitizedApiError
} from './telegram-poller'

const MAX_DIAGNOSTIC_API_ERRORS = 20

export type DisableGroupPrivacyResult = { disabled: true } | { disabled: false; error?: unknown }

export async function disableTelegramGroupPrivacy(
  api: Pick<TelegramBotApiClient, 'setMySettings'>,
  signal?: AbortSignal
): Promise<DisableGroupPrivacyResult> {
  try {
    const ok = await api.setMySettings({
      canReadAllGroupMessages: true,
      signal,
      timeoutMs: TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS
    })
    return ok ? { disabled: true } : { disabled: false }
  } catch (error) {
    return { disabled: false, error }
  }
}

export class TelegramDiagnosticApiErrors {
  private readonly byBot = new Map<string, TelegramSanitizedApiError[]>()

  record(telegramBotId: string, method: string, error: unknown, nowMs: number): void {
    const at = new Date(nowMs).toISOString()
    const entry: TelegramSanitizedApiError =
      error instanceof TelegramApiError
        ? {
            at,
            method: error.method,
            httpStatus: error.httpStatus,
            ...(error.errorCode !== undefined ? { errorCode: error.errorCode } : {}),
            kind: error.kind
          }
        : { at, method, httpStatus: 0, kind: 'network' }
    const list = this.byBot.get(telegramBotId) ?? []
    list.push(entry)
    if (list.length > MAX_DIAGNOSTIC_API_ERRORS) {
      list.splice(0, list.length - MAX_DIAGNOSTIC_API_ERRORS)
    }
    this.byBot.set(telegramBotId, list)
  }

  merge(
    telegramBotId: string,
    poller: TelegramPollerDiagnosticsSnapshot
  ): TelegramPollerDiagnosticsSnapshot {
    const extra = this.byBot.get(telegramBotId)
    if (!extra || extra.length === 0) {
      return poller
    }
    const apiErrors = [...poller.apiErrors, ...extra]
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-MAX_DIAGNOSTIC_API_ERRORS)
    return { ...poller, apiErrors }
  }

  delete(telegramBotId: string): void {
    this.byBot.delete(telegramBotId)
  }
}

export class TelegramStartupPrivacyRunner {
  private readonly aborts = new Map<string, AbortController>()

  runForBots(
    ids: readonly string[],
    deps: {
      getClient: (id: string) => Pick<TelegramBotApiClient, 'setMySettings'> | undefined
      isActive: (id: string) => boolean
      onDisabled: (id: string) => Promise<void>
      onError: (id: string, error: unknown) => void
    }
  ): void {
    for (const id of ids) {
      const client = deps.getClient(id)
      if (client) {
        this.run(id, client, {
          isActive: () => deps.isActive(id),
          onDisabled: () => deps.onDisabled(id),
          onError: (error) => deps.onError(id, error)
        })
      }
    }
  }

  run(
    telegramBotId: string,
    client: Pick<TelegramBotApiClient, 'setMySettings'>,
    hooks: {
      isActive: () => boolean
      onDisabled: () => Promise<void>
      onError: (error: unknown) => void
    }
  ): void {
    this.abort(telegramBotId)
    const controller = new AbortController()
    this.aborts.set(telegramBotId, controller)
    void disableTelegramGroupPrivacy(client, controller.signal)
      .then(async (res) => {
        if (controller.signal.aborted || !hooks.isActive()) {
          return
        }
        if (res.disabled) {
          await hooks.onDisabled().catch(() => undefined)
        } else if (res.error !== undefined) {
          hooks.onError(res.error)
        }
      })
      .finally(() => {
        if (this.aborts.get(telegramBotId) === controller) {
          this.aborts.delete(telegramBotId)
        }
      })
  }

  abort(telegramBotId: string): void {
    this.aborts.get(telegramBotId)?.abort()
    this.aborts.delete(telegramBotId)
  }

  abortAll(): void {
    for (const controller of this.aborts.values()) {
      controller.abort()
    }
    this.aborts.clear()
  }
}
