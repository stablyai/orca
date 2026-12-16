// Opt-in private chat topic & sidebar updates via Bot API 10.5 setMySettings.
import type {
  ConnectorTelegramSetSettingsInput,
  ConnectorTelegramSetSettingsResult
} from '../../shared/connector-bot-telegram-contract'
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS } from './telegram-bot-api'
import type { TelegramHostService } from './telegram-host-service'

export async function setTelegramBotSettings(
  host: TelegramHostService,
  input: ConnectorTelegramSetSettingsInput
): Promise<ConnectorTelegramSetSettingsResult> {
  const client = host.getClient(input.telegramBotId)
  const cred = host.getCredential(input.telegramBotId)
  if (!client || !cred) {
    return { status: 'error', error: 'not_connected' }
  }
  if (input.hasTopicsEnabled === undefined && input.hasTopicSidebar === undefined) {
    return {
      status: 'ok',
      hasTopicsEnabled: Boolean(cred.hasTopicsEnabled),
      hasTopicSidebar: Boolean(cred.hasTopicSidebar)
    }
  }
  try {
    const ok = await client.setMySettings({
      hasTopicsEnabled: input.hasTopicsEnabled,
      hasTopicSidebar: input.hasTopicSidebar,
      timeoutMs: TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS
    })
    if (!ok) {
      return { status: 'error', error: 'api_error' }
    }
    const nextTopics =
      input.hasTopicsEnabled !== undefined ? input.hasTopicsEnabled : Boolean(cred.hasTopicsEnabled)
    const nextSidebar =
      input.hasTopicSidebar !== undefined ? input.hasTopicSidebar : Boolean(cred.hasTopicSidebar)
    await host.updateBotMetadata(input.telegramBotId, {
      ...(input.hasTopicsEnabled !== undefined ? { hasTopicsEnabled: nextTopics } : {}),
      ...(input.hasTopicSidebar !== undefined ? { hasTopicSidebar: nextSidebar } : {})
    })
    return {
      status: 'ok',
      hasTopicsEnabled: nextTopics,
      hasTopicSidebar: nextSidebar
    }
  } catch (error) {
    if (error instanceof TelegramApiError) {
      host.poller.recordApiError(input.telegramBotId, error)
      return { status: 'error', error: error.kind }
    }
    return { status: 'error', error: 'api_error' }
  }
}
