// ownerFence preserves creation provenance; executionOwner tracks later runs resuming reusable children.

import type { JournalReducerState } from './journal-reducer'

export function journalItemExecutionFence(
  state: Pick<JournalReducerState, 'itemFences' | 'itemExecutionOwners'>,
  itemId: string
): number | undefined {
  return state.itemExecutionOwners.get(itemId) ?? state.itemFences.get(itemId)
}
