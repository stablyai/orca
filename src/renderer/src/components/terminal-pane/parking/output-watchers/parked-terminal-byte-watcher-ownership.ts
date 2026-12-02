import { useAppStore } from '@/store/index'

export type ActiveParkedByteWatcherCycle = {
  deactivate: () => void
  stop: () => void
}

type ParkedByteWatcherOwner = {
  tabId: string
  paneId: number
  disposed: boolean
  wroteRuntimeTitleSlot: boolean
  activeCycle: ActiveParkedByteWatcherCycle | null
  startCycle: (context: {
    promoted: boolean
    markRuntimeTitleWritten: () => void
  }) => ActiveParkedByteWatcherCycle
}

type ParkedPtyWatcherBucket = {
  active: ParkedByteWatcherOwner | null
  ownersByTabId: Map<string, ParkedByteWatcherOwner>
}

// One active byte/fact watcher per PTY prevents double-firing, while surviving parked tabs stay registered for seamless handoff.
const parkedWatcherBucketsByPtyId = new Map<string, ParkedPtyWatcherBucket>()

function clearOwnerRuntimeTitle(owner: ParkedByteWatcherOwner): void {
  // Store merge cannot delete title slots; clear this watcher’s exact writes so stale working status cannot survive reveal.
  if (!owner.wroteRuntimeTitleSlot) {
    return
  }
  owner.wroteRuntimeTitleSlot = false
  useAppStore.getState().clearRuntimePaneTitle(owner.tabId, owner.paneId)
}

function lastOwnerInBucket(bucket: ParkedPtyWatcherBucket): ParkedByteWatcherOwner | null {
  let last: ParkedByteWatcherOwner | null = null
  for (const candidate of bucket.ownersByTabId.values()) {
    last = candidate
  }
  return last
}

export function registerParkedByteWatcherOwner(args: {
  ptyId: string
  tabId: string
  paneId: number
  startCycle: ParkedByteWatcherOwner['startCycle']
}): () => void {
  const { ptyId, tabId, paneId, startCycle } = args
  let bucket = parkedWatcherBucketsByPtyId.get(ptyId)
  if (!bucket) {
    bucket = { active: null, ownersByTabId: new Map() }
    parkedWatcherBucketsByPtyId.set(ptyId, bucket)
  }

  // Replace any stale registration for the same tab permanently so a previous park cycle cannot resurrect on dispose.
  const existingSameTab = bucket.ownersByTabId.get(tabId)
  if (existingSameTab) {
    existingSameTab.disposed = true
    bucket.ownersByTabId.delete(tabId)
    const staleCycle = existingSameTab.activeCycle
    existingSameTab.activeCycle = null
    if (bucket.active === existingSameTab) {
      bucket.active = null
    }
    staleCycle?.stop()
    clearOwnerRuntimeTitle(existingSameTab)
  }

  // Keep any other parked tab sharing this PTY registered as standby and stop its old cycle after activating the new one to avoid IPC claim bounce.
  const previousActive = bucket.active
  const previousActiveCycle = previousActive?.activeCycle ?? null
  if (previousActive) {
    previousActive.activeCycle = null
    bucket.active = null
  }

  const owner: ParkedByteWatcherOwner = {
    tabId,
    paneId,
    disposed: false,
    wroteRuntimeTitleSlot: false,
    activeCycle: null,
    startCycle
  }
  const markRuntimeTitleWritten = (): void => {
    owner.wroteRuntimeTitleSlot = true
  }
  bucket.ownersByTabId.set(tabId, owner)
  try {
    owner.activeCycle = owner.startCycle({ promoted: false, markRuntimeTitleWritten })
    bucket.active = owner
  } catch (error) {
    if (bucket.ownersByTabId.get(tabId) === owner) {
      bucket.ownersByTabId.delete(tabId)
    }
    if (bucket.ownersByTabId.size === 0 && parkedWatcherBucketsByPtyId.get(ptyId) === bucket) {
      parkedWatcherBucketsByPtyId.delete(ptyId)
    }
    throw error
  } finally {
    previousActiveCycle?.stop()
  }

  return () => {
    if (owner.disposed) {
      return
    }
    owner.disposed = true
    if (bucket.ownersByTabId.get(tabId) === owner) {
      bucket.ownersByTabId.delete(tabId)
    }
    if (bucket.active === owner) {
      const prevCycle = owner.activeCycle
      owner.activeCycle = null
      bucket.active = null
      prevCycle?.deactivate()
      const nextOwner = lastOwnerInBucket(bucket)
      try {
        if (nextOwner) {
          nextOwner.activeCycle = nextOwner.startCycle({
            promoted: true,
            markRuntimeTitleWritten: () => {
              nextOwner.wroteRuntimeTitleSlot = true
            }
          })
          bucket.active = nextOwner
        }
      } finally {
        prevCycle?.stop()
        clearOwnerRuntimeTitle(owner)
      }
    } else {
      clearOwnerRuntimeTitle(owner)
    }
    if (bucket.ownersByTabId.size === 0 && parkedWatcherBucketsByPtyId.get(ptyId) === bucket) {
      parkedWatcherBucketsByPtyId.delete(ptyId)
    }
  }
}
