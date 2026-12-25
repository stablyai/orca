import type { BotItemRecord } from './bot-items-schema'
import type { BotItemOwnerStatusInput } from './bot-item-passive-wake'
import { BotItemError } from './bot-item-error'

export function assertCustomMove(
  item: BotItemRecord,
  input: BotItemOwnerStatusInput,
  hasAsk: () => boolean
): void {
  if (
    input.customStatus &&
    (input.to !== 'planned' ||
      input.customBotId !== item.ownerBotId ||
      item.status === 'needs_you' ||
      hasAsk())
  ) {
    throw new BotItemError(
      'invalid_argument',
      'Check the item owner and resolve any open question first.'
    )
  }
}
export function sameStatus(item: BotItemRecord, input: BotItemOwnerStatusInput): boolean {
  return item.status === input.to && item.customStatus === input.customStatus
}
export function statusEventData(
  item: BotItemRecord,
  input: BotItemOwnerStatusInput,
  note: string | null
) {
  return {
    from: item.status,
    to: input.to,
    ...(item.customStatus ? { fromCustom: item.customStatus } : {}),
    ...(input.customStatus ? { toCustom: input.customStatus } : {}),
    ...(note ? { note } : {})
  }
}
