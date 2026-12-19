import {
  botPreviewSignal,
  type BotPreviewFacts,
  type BotPreviewSignal
} from '../../../src/shared/bots/bot-collapsed-preview'

/** A listed bot's Agent Activity rank: what it shows the owner, Needs you items counted, and nothing
 *  live for a down host. As on the desktop, Hide sleeping hides a quiet bot unless it is open. */
export function hostBotActivity(
  preview: BotPreviewFacts,
  line: { itemsNeedingYou: number },
  offline: string | undefined,
  rows: readonly { row: { isActive?: boolean } }[]
): { signal: BotPreviewSignal; asleep: boolean } {
  const signal = offline
    ? null
    : botPreviewSignal(
        line.itemsNeedingYou > 0
          ? { ...preview, attention: true, unread: false }
          : { ...preview, unread: false }
      )
  const rawSignal = offline
    ? null
    : botPreviewSignal(line.itemsNeedingYou > 0 ? { ...preview, attention: true } : preview)
  return { signal, asleep: rawSignal === null && !rows.some(({ row }) => row.isActive) }
}
