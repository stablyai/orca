import type { SessionTabsInventoryChange } from './session-tabs-inventory-coalescer'

const MAX_BUFFERED_CENSUS_CHANGES = 256

export type SessionTabsCensusBuffer = {
  add: (
    snapshot: SessionTabsInventoryChange,
    changeSequence: number,
    contentRevision?: number,
    delivery?: 'reconciliation'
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
  delivery?: 'reconciliation'
}

function membershipKey(snapshot: SessionTabsInventoryChange): string {
  return JSON.stringify({
    removed: snapshot.removed === true,
    tabs: snapshot.tabs.map((tab) => ({ type: tab.type, id: tab.id }))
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

  const push = (entry: SessionTabsInventoryChangeWithSequence): number => {
    if (bufferedChanges.length >= MAX_BUFFERED_CENSUS_CHANGES) {
      clear()
      invalidated = true
    }
    return bufferedChanges.push(entry) - 1
  }

  const tryCoalesce = (
    previous: { index: number; changeSequence: number } | undefined,
    entry: SessionTabsInventoryChangeWithSequence
  ): boolean => {
    if (
      !previous ||
      entry.delivery === 'reconciliation' ||
      bufferedChanges[previous.index]?.delivery === 'reconciliation'
    ) {
      return false
    }
    if (entry.changeSequence > previous.changeSequence) {
      bufferedChanges[previous.index] = entry
      previous.changeSequence = entry.changeSequence
    }
    return true
  }

  return {
    add(snapshot, changeSequence, contentRevision, delivery): void {
      const entry: SessionTabsInventoryChangeWithSequence = {
        snapshot,
        changeSequence,
        contentRevision,
        ...(delivery ? { delivery } : {})
      }
      if (snapshot.navigationIntent !== undefined) {
        if (!tryCoalesce(bufferedNavigationIntentByWorktree.get(snapshot.worktree), entry)) {
          bufferedNavigationIntentByWorktree.set(snapshot.worktree, {
            index: push(entry),
            changeSequence
          })
        }
        return
      }
      const nextMembershipKey = membershipKey(snapshot)
      const previous = bufferedOrdinaryChangeByWorktree.get(snapshot.worktree)
      if (previous?.membershipKey === nextMembershipKey && tryCoalesce(previous, entry)) {
        return
      }
      bufferedOrdinaryChangeByWorktree.set(snapshot.worktree, {
        index: push(entry),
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
