import { toast } from 'sonner'
import { settleAllOrThrowFirst } from '../../../../shared/concurrency/map-with-concurrency'
import { switchBotSortToManualAfterDrop, type BotSortSwitchGuard } from './bot-manual-sort-switch'
import { botErrorMessage } from './bot-presentation'

export type BotOrderBatch = { writes: Promise<unknown>[]; ranks: Map<string, number> }

/** Shows the dropped order while its writes settle. */
export async function previewBotOrder(
  pending: BotOrderBatch,
  sortGuard: BotSortSwitchGuard,
  showOrder: (ids: readonly string[]) => void
): Promise<void> {
  try {
    if (sortGuard.shouldSwitch()) {
      showOrder([...pending.ranks].sort((a, b) => a[1] - b[1]).map(([key]) => key))
    }
    await settleAllOrThrowFirst(pending.writes)
    if (sortGuard.shouldSwitch()) {
      switchBotSortToManualAfterDrop()
    }
  } catch (error) {
    toast.error(botErrorMessage(error))
  } finally {
    sortGuard.release()
  }
}
