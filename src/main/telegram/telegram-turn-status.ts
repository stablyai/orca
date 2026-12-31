import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramTurnSlot } from './telegram-bridge-slots'

export async function editTelegramStatus(slot: TelegramTurnSlot, text: string): Promise<void> {
  const { statusRef, meta } = slot
  if (!statusRef || meta.shownText === text) {
    return
  }
  meta.shownText = text
  await meta.client
    .editMessageText({
      ...statusRef,
      text,
      replyMarkup: buildStopKeyboard(slot.stopToken),
      // Only a plan adds lines; a link inside a step must not add a preview card.
      disableWebPagePreview: text.includes('\n')
    })
    .catch(() => {
      // Refused or unknown: the same text may be sent again.
      if (meta.shownText === text) {
        meta.shownText = undefined
      }
    })
}
