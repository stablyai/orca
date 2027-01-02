export type WorktreeFolderNameDraftState = {
  draft: string
  /** Last value confirmed by the owning host or settings store. */
  confirmed: string
  /** Tracks the prop value already reconciled so external reloads replace drafts. */
  lastSyncedSaved: string
  writeId: number
  lastConfirmedWriteId: number
  inFlightWrites: Map<number, string>
}

export function createWorktreeFolderNameDraftState(saved: string): WorktreeFolderNameDraftState {
  return {
    draft: saved,
    confirmed: saved,
    lastSyncedSaved: saved,
    writeId: 0,
    lastConfirmedWriteId: 0,
    inFlightWrites: new Map()
  }
}

export function syncSavedWorktreeFolderNameDraft(
  state: WorktreeFolderNameDraftState,
  saved: string
): boolean {
  if (saved === state.lastSyncedSaved) {
    return false
  }
  state.lastSyncedSaved = saved
  const isOwnEcho = saved === state.confirmed || [...state.inFlightWrites.values()].includes(saved)
  if (!isOwnEcho) {
    state.confirmed = saved
    state.lastConfirmedWriteId = state.writeId
    state.draft = saved
    return true
  }
  return false
}

export function beginWorktreeFolderNameWrite(
  state: WorktreeFolderNameDraftState,
  next: string
): number {
  const writeId = ++state.writeId
  state.draft = next
  state.inFlightWrites.set(writeId, next)
  return writeId
}

export function editWorktreeFolderNameDraft(
  state: WorktreeFolderNameDraftState,
  next: string
): void {
  state.draft = next
}

/** Returns the restored draft when the latest failed write is still displayed, else null. */
export function settleWorktreeFolderNameWrite(
  state: WorktreeFolderNameDraftState,
  writeId: number,
  sent: string,
  ok: boolean
): string | null {
  state.inFlightWrites.delete(writeId)
  if (ok) {
    if (writeId >= state.lastConfirmedWriteId) {
      state.lastConfirmedWriteId = writeId
      state.confirmed = sent
    }
    return null
  }
  if (writeId === state.writeId && state.draft === sent) {
    state.draft = state.confirmed
    state.lastSyncedSaved = state.confirmed
    return state.confirmed
  }
  return null
}
