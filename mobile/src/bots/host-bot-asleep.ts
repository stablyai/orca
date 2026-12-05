import {
  botPreviewSignal,
  type BotPreviewFacts
} from '../../../src/shared/bots/bot-collapsed-preview'

/** As on the desktop: nothing live, asking or unread (a down host shows none), and not the open bot. */
export function hostBotAsleep(
  preview: BotPreviewFacts,
  line: { itemsNeedingYou: number },
  offline: string | undefined,
  rows: readonly { row: { isActive?: boolean } }[]
): boolean {
  const quiet = Boolean(offline) || (botPreviewSignal(preview) === null && !line.itemsNeedingYou)
  return quiet && !rows.some((line) => line.row.isActive)
}
