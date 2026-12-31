import type { JournalIndexStorageFactory } from '../input-order/journal-index-storage'
import { memoryJournalInputIndexStorage } from './journal-memory-input-index-storage'
import { memoryJournalStateQueries } from './journal-memory-state-queries'

export const memoryJournalIndexStorage: JournalIndexStorageFactory = {
  map: memoryJournalInputIndexStorage.map,
  set: memoryJournalInputIndexStorage.set,
  orderFacts: memoryJournalInputIndexStorage.orderFacts,
  cardFacts: memoryJournalInputIndexStorage.cardFacts,
  observationFacts: memoryJournalInputIndexStorage.observationFacts,
  evidenceFacts: memoryJournalInputIndexStorage.evidenceFacts,
  linkFacts: memoryJournalInputIndexStorage.linkFacts,
  place: memoryJournalInputIndexStorage.place,
  queuedRows: memoryJournalInputIndexStorage.queuedRows,
  submissions: memoryJournalInputIndexStorage.submissions,
  newestTurn: memoryJournalInputIndexStorage.newestTurn,
  stateQueries: () => memoryJournalStateQueries
}
