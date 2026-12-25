/** Saved facts a resume decision reads by name, without opening or restoring the chat's journal. */
export type SavedProviderTurnReads = {
  /** Whether any saved turn belongs to the provider session with this native id, or, with
   *  `sinceFence`, any turn was written at or after that fence. */
  hasProviderTurn(sessionId: string, nativeId: string, sinceFence?: number): Promise<boolean>
  /** Whether an item with this exact journal key has been recorded in the chat's journal. */
  hasRecordedItem?(sessionId: string, itemId: string): Promise<boolean>
}

/** Unreadable journals cannot prove no exchange. */
export async function nothingExchangedOn(
  reads: SavedProviderTurnReads,
  sessionId: string,
  nativeId: string,
  sinceFence?: number
): Promise<boolean> {
  try {
    return !(await reads.hasProviderTurn(sessionId, nativeId, sinceFence))
  } catch {
    return false
  }
}

/** Unreadable journals cannot prove a saved marker exists. */
export async function savedItemRecorded(
  reads: SavedProviderTurnReads,
  sessionId: string,
  itemId: string
): Promise<boolean> {
  if (!reads.hasRecordedItem) {
    return false
  }
  try {
    return await reads.hasRecordedItem(sessionId, itemId)
  } catch {
    return false
  }
}
