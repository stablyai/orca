import type { JournalDomainEventChanges } from './journal-domain-schema'

export function readJournalEventChanges(json: string): JournalDomainEventChanges | null {
  let changes: JournalDomainEventChanges
  try {
    changes = JSON.parse(json)
  } catch {
    return null
  }
  const ids = (value: unknown) =>
    Array.isArray(value) && value.every((id) => typeof id === 'string')
  return Array.isArray(changes?.items) &&
    changes.items.every((item) => typeof item?.itemId === 'string') &&
    ids(changes.submissions) &&
    (changes.removedItemIds === undefined || ids(changes.removedItemIds))
    ? changes
    : null
}
