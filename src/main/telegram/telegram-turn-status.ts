import type { ConnectorTurnActivity } from '../../shared/connectors/connector-turn-activity-contract'
import { formatPlanSteps } from '../local-connectors/plan-steps'
import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramTurnSlot } from './telegram-bridge-slots'

export const TELEGRAM_WORKING_TEXT = 'Working on it…'

/** Sent without a parse mode, so markup characters in a step stay literal. */
export function telegramStatusText(
  activity: Pick<ConnectorTurnActivity, 'text' | 'steps'>
): string {
  const line = activity.text || TELEGRAM_WORKING_TEXT
  const plan = formatPlanSteps(activity.steps ?? [])
  return plan ? `${line}\n\n${plan}` : line
}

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
