import { useSyncExternalStore } from 'react'
import { subscribeToBotCatalog } from './bot-catalog-read'
import { readKnownNoBot } from './bot-catalog-snapshot'

const readNotKnown = (): boolean => false
const subscribeToNothing = (): (() => void) => () => {}

/** `readKnownNoBot`, kept current (and the bot lists read) while `enabled`; false while it isn't. */
export function useKnownNoBot(enabled: boolean): boolean {
  const read = enabled ? readKnownNoBot : readNotKnown
  return useSyncExternalStore(enabled ? subscribeToBotCatalog : subscribeToNothing, read, read)
}
