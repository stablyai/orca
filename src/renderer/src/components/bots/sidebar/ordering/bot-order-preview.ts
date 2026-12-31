import { toast } from 'sonner'
import { switchBotSortToManualAfterDrop, type BotSortSwitchGuard } from './bot-manual-sort-switch'
import { botErrorMessage } from '../../core/bot-presentation'

/** Shows the dropped order while it is saved. */
export async function previewBotOrder(
  order: readonly string[],
  saved: Promise<void>,
  sortGuard: BotSortSwitchGuard,
  showOrder: (ids: readonly string[]) => void
): Promise<void> {
  try {
    if (sortGuard.shouldSwitch()) {
      showOrder(order)
    }
    await saved
    if (sortGuard.shouldSwitch()) {
      switchBotSortToManualAfterDrop()
    }
  } catch (error) {
    toast.error(botErrorMessage(error))
  } finally {
    sortGuard.release()
  }
}
