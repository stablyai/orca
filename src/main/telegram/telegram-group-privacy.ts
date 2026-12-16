// Best-effort one-shot Group Privacy disable via Bot API 10.5 setMySettings.
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS, type TelegramBotApiClient } from './telegram-bot-api'

export function disableTelegramGroupPrivacy(params: {
  client: Pick<TelegramBotApiClient, 'setMySettings'>
  isActive: () => boolean
  needsMetadataUpdate: () => boolean
  markDisabled: () => Promise<unknown>
  recordError: (error: TelegramApiError) => void
  onSettled?: () => void
}): void {
  void params.client
    .setMySettings({
      canReadAllGroupMessages: true,
      timeoutMs: TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS
    })
    .then(
      async (ok) => {
        if (ok && params.isActive() && params.needsMetadataUpdate()) {
          await params.markDisabled().catch(() => undefined)
        }
      },
      (err: unknown) => {
        if (params.isActive() && err instanceof TelegramApiError) {
          params.recordError(err)
        }
      }
    )
    .finally(() => {
      params.onSettled?.()
    })
}
