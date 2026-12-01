import type { SessionTabsInventoryChange } from './session-tabs-inventory-coalescer'

const MAX_BUFFERED_CENSUS_CHANGES = 256

export type SessionTabsCensusBuffer = {
  add: (
    snapshot: SessionTabsInventoryChange,
    changeSequence: number,
    contentRevision?: number
  ) => void
  takeSortedAfter: (changeSequence: number) => SessionTabsInventoryChangeWithSequence[]
  isInvalidated: () => boolean
  resetInvalidation: () => void
  clear: () => void
}

export type SessionTabsInventoryChangeWithSequence = {
  snapshot: SessionTabsInventoryChange
  changeSequence: number
  contentRevision?: number
}

function membershipKey(snapshot: SessionTabsInventoryChange): string {
  return JSON.stringify({
    removed: snapshot.removed === true,
    tabs: snapshot.tabs.map((tab) => ({
      type: tab.type,
      id: tab.id
    }))
  })
}

/** Buffers live changes arriving during initial census collection with bounded memory. */
export function createSessionTabsCensusBuffer(): SessionTabsCensusBuffer {
  const bufferedChanges: SessionTabsInventoryChangeWithSequence[] = []
  const bufferedOrdinaryChangeByWorktree = new Map<
    string,
    { index: number; membershipKey: string; changeSequence: number }
  >()
  const bufferedNavigationIntentByWorktree = new Map<
    string,
    { index: number; changeSequence: number }
  >()
  let invalidated = false

  const clear = (): void => {
    bufferedChanges.length = 0
    bufferedOrdinaryChangeByWorktree.clear()
    bufferedNavigationIntentByWorktree.clear()
  }

  const reserve = (): void => {
    if (bufferedChanges.length < MAX_BUFFERED_CENSUS_CHANGES) {
      return
    }
    clear()
    invalidated = true
  }

  return {
    add(snapshot, changeSequence, contentRevision): void {
      if (snapshot.navigationIntent !== undefined) {
        const previous = bufferedNavigationIntentByWorktree.get(snapshot.worktree)
        if (previous) {
          if (changeSequence > previous.changeSequence) {
            bufferedChanges[previous.index] = { snapshot, changeSequence, contentRevision }
            previous.changeSequence = changeSequence
          }
          return
        }
        reserve()
        const index = bufferedChanges.push({ snapshot, changeSequence, contentRevision }) - 1
        bufferedNavigationIntentByWorktree.set(snapshot.worktree, { index, changeSequence })
        return
      }
      const nextMembershipKey = membershipKey(snapshot)
      const previous = bufferedOrdinaryChangeByWorktree.get(snapshot.worktree)
      if (previous?.membershipKey === nextMembershipKey) {
        if (changeSequence > previous.changeSequence) {
          bufferedChanges[previous.index] = { snapshot, changeSequence, contentRevision }
          previous.changeSequence = changeSequence
        }
        return
      }
      reserve()
      const index = bufferedChanges.push({ snapshot, changeSequence, contentRevision }) - 1
      bufferedOrdinaryChangeByWorktree.set(snapshot.worktree, {
        index,
        membershipKey: nextMembershipKey,
        changeSequence
      })
    },
    takeSortedAfter(changeSequence): SessionTabsInventoryChangeWithSequence[] {
      const sorted = bufferedChanges
        .filter((entry) => entry.changeSequence > changeSequence)
        .sort((left, right) => left.changeSequence - right.changeSequence)
      clear()
      return sorted
    },
    isInvalidated: () => invalidated,
    resetInvalidation: () => {
      invalidated = false
    },
    clear
  }
}
