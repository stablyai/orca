// What orchestration's cleanup asks the items before it retires Dispatches.
import type { BotItemsHost } from './bot-items-runtime'

/** The Dispatches an item still needs. Ones answered as free have had their ends kept on their items. */
export function botItemDispatchHolds(
  items: () => Pick<BotItemsHost, 'itemWrites' | 'existingStore' | 'keepRetiringWorkers'>
) {
  return {
    writeRevision: () => items().itemWrites.value,
    readHeldDispatches: async (dispatchIds: readonly string[]) => {
      try {
        const store = await items().existingStore(false)
        if (!store) {
          return new Set<string>()
        }
        const holds = await store.activeCleanupHolds({
          dispatches: dispatchIds,
          prs: [],
          automations: []
        })
        if (!holds.verified) {
          return 'unverified' as const
        }
        if (holds.dispatches.length === 0) {
          await items().keepRetiringWorkers(store, dispatchIds)
        }
        return new Set(holds.dispatches)
      } catch (error) {
        // The records stay for the next pass.
        console.warn('[bots] items: could not clear Dispatches for cleanup', error)
        return 'unverified' as const
      }
    }
  }
}
