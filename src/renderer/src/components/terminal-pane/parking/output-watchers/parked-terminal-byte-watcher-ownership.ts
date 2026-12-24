import { useAppStore } from '@/store/index'
import {
  readLiveRuntimePaneTitle,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { getTerminalTab } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import { clearWorkingIndicators } from '../../../../../../shared/agent-status/title/agent-title-working-indicators'

export type ActiveParkedByteWatcherCycle = {
  detachForHandoff: (options?: { toOtherTab: boolean }) => void
  stop: () => void
}

type ParkedByteWatcherOwner = {
  tabId: string
  paneId: number
  drivesTabTitle: boolean
  disposed: boolean
  hadRuntimeTitleSlot: boolean
  hasUnverifiedPreExistingSlot: boolean
  wroteRuntimeTitleSlot: boolean
  activeCycle: ActiveParkedByteWatcherCycle | null
  startCycle: (context: {
    promoted: boolean
    tookOverFromOtherTab: boolean
    handoffTitle?: string
    markRuntimeTitleWritten: () => void
  }) => ActiveParkedByteWatcherCycle
}

type ParkedPtyWatcherBucket = {
  active: ParkedByteWatcherOwner | null
  lastKnownTitle: string | undefined
  ownersByTabId: Map<string, ParkedByteWatcherOwner>
}

// One active byte/fact watcher per PTY prevents double-firing, while surviving parked tabs stay registered for seamless handoff.
const parkedWatcherBucketsByPtyId = new Map<string, ParkedPtyWatcherBucket>()

function clearOwnerRuntimeTitle(
  owner: ParkedByteWatcherOwner,
  options?: { clearPreExisting?: boolean }
): void {
  // Store merge cannot delete title slots; clear watcher writes (and pre-park titles on standby demotion) so stale working status cannot strand.
  const state = useAppStore.getState()
  const hasPreExistingTitle =
    options?.clearPreExisting === true &&
    readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, owner.tabId, owner.paneId) !==
      undefined
  if (options?.clearPreExisting === true) {
    owner.hadRuntimeTitleSlot = false
    owner.hasUnverifiedPreExistingSlot = false
  }
  if (!owner.wroteRuntimeTitleSlot && !hasPreExistingTitle) {
    return
  }
  owner.wroteRuntimeTitleSlot = false
  state.clearRuntimePaneTitle(owner.tabId, owner.paneId)
}

function clearDemotedStandbyWorkingTabTitle(owner: ParkedByteWatcherOwner): void {
  // Status readers fall back to tab.title once the pane slot clears; strip stale working/permission indicators from demoted standby tabs.
  if (!owner.drivesTabTitle) {
    return
  }
  const state = useAppStore.getState()
  if (!state.tabsByWorktree) {
    return
  }
  const tab = getTerminalTab(state.tabsByWorktree, owner.tabId)
  if (!tab || typeof tab.title !== 'string') {
    return
  }
  const currentTitle = readLiveTerminalTabTitle(owner.tabId, tab.title)
  const currentStatus = detectAgentStatusFromTitle(currentTitle)
  if (currentStatus !== 'working' && currentStatus !== 'permission') {
    return
  }
  const stripped = currentStatus === 'working' ? clearWorkingIndicators(currentTitle) : ''
  const strippedStatus = stripped ? detectAgentStatusFromTitle(stripped) : null
  const nextTitle =
    stripped !== currentTitle && strippedStatus !== 'working' && strippedStatus !== 'permission'
      ? stripped
      : ''
  state.updateTabTitle(owner.tabId, nextTitle)
}

function snapshotOwnerLiveTitle(owner: ParkedByteWatcherOwner): string | undefined {
  return readLiveRuntimePaneTitle(
    useAppStore.getState().runtimePaneTitlesByTabId,
    owner.tabId,
    owner.paneId
  )
}

function markOwnerRuntimeTitleWritten(owner: ParkedByteWatcherOwner): void {
  owner.wroteRuntimeTitleSlot = true
  owner.hasUnverifiedPreExistingSlot = false
}

function syncBucketTitleFromOutgoingOwner(
  bucket: ParkedPtyWatcherBucket,
  outgoing: ParkedByteWatcherOwner
): void {
  // Never let an incoming takeover tab’s unverified pre-existing slot overwrite or clear the bucket’s title lineage.
  if (outgoing.hasUnverifiedPreExistingSlot) {
    return
  }
  const liveTitle = snapshotOwnerLiveTitle(outgoing)
  if (liveTitle !== undefined) {
    bucket.lastKnownTitle = liveTitle
  } else if (outgoing.wroteRuntimeTitleSlot || outgoing.hadRuntimeTitleSlot) {
    // External callers (tab close / PTY exit) clear the slot before dispose; never resurrect an older title.
    bucket.lastKnownTitle = undefined
  }
}

function seedIncomingOwnerRuntimeTitle(
  owner: ParkedByteWatcherOwner,
  title: string | undefined
): void {
  // Move live working/permission status to the new owner so handoff never drops status until the next title frame.
  if (title === undefined || owner.wroteRuntimeTitleSlot) {
    return
  }
  const state = useAppStore.getState()
  if (
    !owner.hasUnverifiedPreExistingSlot &&
    readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, owner.tabId, owner.paneId) !==
      undefined
  ) {
    return
  }
  markOwnerRuntimeTitleWritten(owner)
  state.setRuntimePaneTitle(owner.tabId, owner.paneId, title, {
    alsoTabTitle: owner.drivesTabTitle
  })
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
  drivesTabTitle: boolean
  initialTitle?: string
  startCycle: ParkedByteWatcherOwner['startCycle']
}): () => void {
  const { ptyId, tabId, paneId, drivesTabTitle, initialTitle, startCycle } = args
  let bucket = parkedWatcherBucketsByPtyId.get(ptyId)
  if (!bucket) {
    bucket = { active: null, lastKnownTitle: initialTitle, ownersByTabId: new Map() }
    parkedWatcherBucketsByPtyId.set(ptyId, bucket)
  }

  // Replace any stale registration for the same tab permanently so a previous park cycle cannot resurrect on dispose.
  const existingSameTab = bucket.ownersByTabId.get(tabId)
  const previousActive = bucket.active
  const previousActiveCycle = previousActive?.activeCycle ?? null
  if (existingSameTab) {
    existingSameTab.disposed = true
    bucket.ownersByTabId.delete(tabId)
    if (existingSameTab !== previousActive) {
      clearOwnerRuntimeTitle(existingSameTab)
    }
  }

  // Keep any other parked tab sharing this PTY registered as standby; detach its subscriptions before starting the new cycle so queued bursts hand off and stop after to avoid IPC claim bounce.
  if (previousActive) {
    previousActive.activeCycle = null
    bucket.active = null
  }

  const demotedOtherTab = previousActive !== null && previousActive.tabId !== tabId
  const tookOverSharedBucket = demotedOtherTab || (!previousActive && bucket.ownersByTabId.size > 0)
  const hasPreExistingSlot =
    readLiveRuntimePaneTitle(useAppStore.getState().runtimePaneTitlesByTabId, tabId, paneId) !==
    undefined

  const owner: ParkedByteWatcherOwner = {
    tabId,
    paneId,
    drivesTabTitle,
    disposed: false,
    hadRuntimeTitleSlot: hasPreExistingSlot,
    hasUnverifiedPreExistingSlot:
      hasPreExistingSlot &&
      (tookOverSharedBucket || previousActive?.hasUnverifiedPreExistingSlot === true),
    wroteRuntimeTitleSlot: false,
    activeCycle: null,
    startCycle
  }
  const markRuntimeTitleWritten = (): void => markOwnerRuntimeTitleWritten(owner)
  bucket.ownersByTabId.set(tabId, owner)
  try {
    if (previousActive) {
      syncBucketTitleFromOutgoingOwner(bucket, previousActive)
      previousActiveCycle?.detachForHandoff({ toOtherTab: demotedOtherTab })
      clearOwnerRuntimeTitle(previousActive, { clearPreExisting: demotedOtherTab })
      if (demotedOtherTab) {
        clearDemotedStandbyWorkingTabTitle(previousActive)
      }
    }
    owner.activeCycle = owner.startCycle({
      promoted: false,
      tookOverFromOtherTab: tookOverSharedBucket,
      handoffTitle: bucket.lastKnownTitle,
      markRuntimeTitleWritten
    })
    bucket.active = owner
    if (previousActive || tookOverSharedBucket) {
      seedIncomingOwnerRuntimeTitle(owner, bucket.lastKnownTitle)
    }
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
      const nextOwner = lastOwnerInBucket(bucket)
      try {
        if (nextOwner) {
          syncBucketTitleFromOutgoingOwner(bucket, owner)
          prevCycle?.detachForHandoff()
          clearOwnerRuntimeTitle(owner)
          nextOwner.activeCycle = nextOwner.startCycle({
            promoted: true,
            tookOverFromOtherTab: true,
            handoffTitle: bucket.lastKnownTitle,
            markRuntimeTitleWritten: () => markOwnerRuntimeTitleWritten(nextOwner)
          })
          bucket.active = nextOwner
          seedIncomingOwnerRuntimeTitle(nextOwner, bucket.lastKnownTitle)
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
