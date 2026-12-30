// Best-effort one-shot Bot API 10.5 setMySettings defaults (group privacy, and private-chat topics on new connect).
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS, type TelegramBotApiClient } from './telegram-bot-api'

export type TelegramDefaultSettingsPatch = {
  canReadAllGroupMessages?: boolean
  hasTopicsEnabled?: boolean
}

const GROUP_PRIVACY_ONLY = { canReadAllGroupMessages: true } as const
const NEW_BOT_DEFAULTS = {
  canReadAllGroupMessages: true,
  hasTopicsEnabled: true,
  allowsUsersToCreateTopics: true,
  hasTopicSidebar: true
} as const

function needsPatch(
  current: TelegramDefaultSettingsPatch | undefined,
  patch: TelegramDefaultSettingsPatch
): boolean {
  return Boolean(
    current &&
    ((patch.canReadAllGroupMessages !== undefined &&
      current.canReadAllGroupMessages !== patch.canReadAllGroupMessages) ||
      (patch.hasTopicsEnabled !== undefined && current.hasTopicsEnabled !== patch.hasTopicsEnabled))
  )
}

export function applyTelegramDefaultSettings(params: {
  client: Pick<TelegramBotApiClient, 'setMySettings'>
  includePrivateTopics: boolean
  isActive: () => boolean
  getCurrent: () => TelegramDefaultSettingsPatch | undefined
  updateMetadata: (patch: TelegramDefaultSettingsPatch) => Promise<unknown>
  recordError: (error: TelegramApiError) => void
}): void {
  const settings = params.includePrivateTopics ? NEW_BOT_DEFAULTS : GROUP_PRIVACY_ONLY
  const fullPatch: TelegramDefaultSettingsPatch = params.includePrivateTopics
    ? { canReadAllGroupMessages: true, hasTopicsEnabled: true }
    : GROUP_PRIVACY_ONLY
  const save = (patch: TelegramDefaultSettingsPatch) => {
    if (params.isActive() && needsPatch(params.getCurrent(), patch)) {
      void params.updateMetadata(patch).catch(() => undefined)
    }
  }
  void params.client
    .setMySettings({ ...settings, timeoutMs: TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS })
    .then(
      (ok) => ok && save(fullPatch),
      (err: unknown) => {
        if (!params.isActive() || !(err instanceof TelegramApiError)) {
          return
        }
        params.recordError(err)
        // If Telegram rejects a topic flag with 400, still disable group privacy without logging a second error.
        if (
          params.includePrivateTopics &&
          (err.errorCode ?? err.httpStatus) === 400 &&
          needsPatch(params.getCurrent(), GROUP_PRIVACY_ONLY)
        ) {
          void params.client
            .setMySettings({
              ...GROUP_PRIVACY_ONLY,
              timeoutMs: TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS
            })
            .then(
              (ok) => ok && save(GROUP_PRIVACY_ONLY),
              () => undefined
            )
        }
      }
    )
}
