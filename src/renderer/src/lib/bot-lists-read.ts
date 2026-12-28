import {
  isBotHostListingHydrated,
  readBotHostIds,
  readBotHostListed,
  readBotHostState,
  subscribeToBotChanges
} from './bot-catalog-snapshot'
import { readBotGroupHostListed, subscribeToBotGroupChanges } from './bot-group-catalog-snapshot'
import { readKeptBotHostList } from './bot-host-kept-lists'

/** Whether every host's bots and groups are known: read now, or kept for one that is away. */
export const readBotListsRead = (): boolean =>
  isBotHostListingHydrated() &&
  readBotHostIds().every((id) =>
    readBotHostState(id) === 'live'
      ? readBotHostListed(id) && readBotGroupHostListed(id)
      : readKeptBotHostList(id) !== null
  )

export function subscribeToBotLists(listener: () => void): () => void {
  const stops = [subscribeToBotChanges(listener), subscribeToBotGroupChanges(listener)]
  return () => stops.forEach((stop) => stop())
}
