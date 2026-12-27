import { useSyncExternalStore } from 'react'
import { subscribeToBotCatalog } from './bot-catalog'
import { readKnownNoBot } from './bot-catalog-snapshot'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const readNotKnown = (): boolean => false
/** `readKnownNoBot`, kept current (and the bot lists read) while `enabled`; false while it isn't. */
export function useKnownNoBot(enabled: boolean): boolean {
  const read = enabled ? readKnownNoBot : readNotKnown
  return useSyncExternalStore(enabled ? subscribeToBotCatalog : subscribeToNothing, read, read)
}
