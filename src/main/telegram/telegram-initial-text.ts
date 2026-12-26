// Non-blocking, one-time profile text for a bot one-tap setup just created; fills only empty fields.
import { errorMessage } from '../../shared/errors/error-message'
import { redactTelegramTokenFromText } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'

const INITIAL_TEXT_TIMEOUT_MS = 10_000
// Same words as Orca's Slack apps.
const ABOUT = 'An Orca bot'
const DESCRIPTION = 'An Orca bot. It works on its owner’s computer and answers here.'

export async function applyInitialTelegramText(api: TelegramBotApiClient): Promise<void> {
  const signal = AbortSignal.timeout(INITIAL_TEXT_TIMEOUT_MS)
  try {
    if (!(await api.getMyDescription(signal)).description) {
      await api.setMyDescription(DESCRIPTION, signal)
    }
    if (!(await api.getMyShortDescription(signal)).short_description) {
      await api.setMyShortDescription(ABOUT, signal)
    }
  } catch (error) {
    const msg = redactTelegramTokenFromText(errorMessage(error))
    console.warn('[telegram-setup] initial profile text skipped:', msg)
  }
}
