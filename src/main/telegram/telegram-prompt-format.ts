// Inline keyboard builders and status clipping for Telegram prompt cards.
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { TelegramInlineKeyboardMarkup } from './telegram-api-types'
import { escapeTelegramHtml, TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'

export const buildStopKeyboard = (id: string): TelegramInlineKeyboardMarkup => ({
  inline_keyboard: [[{ text: 'Stop', callback_data: `s:${id.slice(0, 48)}`, style: 'danger' }]]
})

export function buildPromptKeyboard(
  token: string,
  options: readonly { id: string; label: string }[],
  isApproval: boolean
): TelegramInlineKeyboardMarkup {
  const rows: TelegramInlineKeyboardMarkup['inline_keyboard'] = []
  for (let i = 0; i < options.length; i += 2) {
    rows.push(
      options.slice(i, i + 2).map((opt, off) => {
        const key = `${opt.id} ${opt.label}`
        const style = !isApproval
          ? undefined
          : /deny|reject|decline|cancel/i.test(key)
            ? 'danger'
            : /approve|allow|yes|accept/i.test(key)
              ? 'success'
              : undefined
        return {
          text: sliceAtCodeUnitLimit(opt.label, 64),
          callback_data: `p:${token}:${i + off}`.slice(0, 64),
          ...(style ? { style } : {})
        }
      })
    )
  }
  return { inline_keyboard: rows }
}

/** A prompt card's text plus a status line, clipped so the edit still fits one message. */
export function promptWithStatus(promptText: string, status: string): string {
  const clippedStatus = sliceAtCodeUnitLimit(status, TELEGRAM_MAX_MESSAGE_CHARS)
  const room = Math.max(0, TELEGRAM_MAX_MESSAGE_CHARS - clippedStatus.length - 2)
  const clippedPrompt = room > 0 ? sliceAtCodeUnitLimit(promptText, room) : ''
  return clippedPrompt
    ? `${escapeTelegramHtml(clippedPrompt)}\n\n${escapeTelegramHtml(clippedStatus)}`
    : escapeTelegramHtml(clippedStatus)
}
