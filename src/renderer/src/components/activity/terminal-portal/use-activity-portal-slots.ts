import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { hasActivityThreadWorkspace } from '../thread-list/activity-thread-actions'
import type {
  ActivityTerminalPortalSlotId,
  AgentPaneThread
} from '../threads/activity-thread-types'
import type { AgentPaneThreadsStoreData } from '../threads/use-agent-pane-thread-store-data'
import {
  reconcileActivityPortalThreads,
  resolveActivityPortalSwap
} from './activity-portal-thread-reconciliation'
import {
  setActivityTerminalPortals,
  type ActivityTerminalPortalTarget
} from './activity-terminal-portal'
import {
  otherActivityTerminalSlot,
  useActivityTerminalLoadingLabel,
  useActivityTerminalPortalStatus
} from './activity-terminal-portal-status'

function hasLiveThreadTab(
  thread: AgentPaneThread,
  tabsByWorktree: AgentPaneThreadsStoreData['tabsByWorktree']
): boolean {
  return (tabsByWorktree[thread.worktree.id] ?? []).some((tab) => tab.id === thread.tab.id)
}

/** Two slots of the same size: the next terminal loads in the hidden one and is swapped in once it is ready. */
export function useActivityPortalSlots({
  allThreads,
  selectedPaneKey,
  storeData
}: {
  allThreads: readonly AgentPaneThread[]
  selectedPaneKey: string | null
  storeData: AgentPaneThreadsStoreData
}) {
  const [displayedPaneKey, setDisplayedPaneKey] = useState<string | null>(null)
  const [activeSlotId, setActiveSlotId] = useState<ActivityTerminalPortalSlotId>('primary')
  const [primaryTargetEl, setPrimaryTargetEl] = useState<HTMLElement | null>(null)
  const [secondaryTargetEl, setSecondaryTargetEl] = useState<HTMLElement | null>(null)

  // Workspace lookups read live host state; the selected and displayed thread are looked up together.
  const selectedThread = selectedPaneKey
    ? (allThreads.find((thread) => thread.paneKey === selectedPaneKey) ?? null)
    : null
  const selectedWorktreeAvailable = selectedThread
    ? hasActivityThreadWorkspace(selectedThread, storeData)
    : false
  // Repo-less terminal buckets can have activity rows but no workspace Terminal portal.
  const selectedHasLiveTab =
    selectedThread !== null &&
    selectedWorktreeAvailable &&
    hasLiveThreadTab(selectedThread, storeData.tabsByWorktree)
  const displayedThread = displayedPaneKey
    ? (allThreads.find((thread) => thread.paneKey === displayedPaneKey) ?? null)
    : null
  const displayedHasLiveTab =
    displayedThread !== null &&
    hasActivityThreadWorkspace(displayedThread, storeData) &&
    hasLiveThreadTab(displayedThread, storeData.tabsByWorktree)
  const { visibleThread, stagedThread } = reconcileActivityPortalThreads({
    selectedThread,
    displayedThread,
    selectedHasLiveTab,
    displayedHasLiveTab
  })

  const stagedSlotId = otherActivityTerminalSlot(activeSlotId)
  const targetBySlot = {
    primary: primaryTargetEl,
    secondary: secondaryTargetEl
  } satisfies Record<ActivityTerminalPortalSlotId, HTMLElement | null>
  const activeTargetEl = targetBySlot[activeSlotId]
  const stagedTargetEl = targetBySlot[stagedSlotId]
  const visibleStatus = useActivityTerminalPortalStatus(
    activeTargetEl,
    visibleThread?.paneKey ?? null,
    visibleThread?.migrationUnsupportedPtyId !== undefined
  )
  const stagedStatus = useActivityTerminalPortalStatus(
    stagedTargetEl,
    stagedThread?.paneKey ?? null,
    stagedThread?.migrationUnsupportedPtyId !== undefined
  )
  const visiblePortalReady = visibleStatus === 'ready'
  const stagedPortalReady = stagedStatus === 'ready'
  const stagedPortalUnavailable = stagedStatus === 'unavailable'
  const showTerminalLoadingLabel = useActivityTerminalLoadingLabel(
    Boolean(visibleThread && !stagedThread && !visiblePortalReady)
  )

  const setPrimaryPortalTarget = useCallback((target: HTMLElement | null): void => {
    setPrimaryTargetEl(target)
  }, [])

  const setSecondaryPortalTarget = useCallback((target: HTMLElement | null): void => {
    setSecondaryTargetEl(target)
  }, [])

  // Anchor portals to selected thread IDs to avoid stale-last-tab flashes. Memoize descriptors for subscriber bailouts.
  const portalDescriptors = useMemo(() => {
    const descriptors: ActivityTerminalPortalTarget[] = []
    if (visibleThread && activeTargetEl) {
      descriptors.push({
        slotId: activeSlotId,
        requestToken: `${activeSlotId}:${visibleThread.paneKey}`,
        target: activeTargetEl,
        worktreeId: visibleThread.worktree.id,
        tabId: visibleThread.tab.id,
        paneKey: visibleThread.paneKey,
        forceUnavailable: visibleThread.migrationUnsupportedPtyId !== undefined,
        active: true
      })
    }
    if (stagedThread && stagedTargetEl) {
      descriptors.push({
        slotId: stagedSlotId,
        requestToken: `${stagedSlotId}:${stagedThread.paneKey}`,
        target: stagedTargetEl,
        worktreeId: stagedThread.worktree.id,
        tabId: stagedThread.tab.id,
        paneKey: stagedThread.paneKey,
        forceUnavailable: stagedThread.migrationUnsupportedPtyId !== undefined,
        active: false
      })
    }
    return descriptors
  }, [activeSlotId, activeTargetEl, stagedSlotId, stagedTargetEl, stagedThread, visibleThread])

  // A staged swap selects its displayed thread, preventing self-repetition.
  useLayoutEffect(() => {
    const swap = resolveActivityPortalSwap({
      selectedThread,
      selectedHasLiveTab,
      visibleThread,
      stagedThread,
      visiblePortalReady,
      stagedPortalReady,
      stagedPortalUnavailable
    })
    if (swap?.kind === 'clear') {
      setDisplayedPaneKey(null)
      return
    }
    if (swap?.kind === 'swap-staged') {
      // Swap stale selections to unavailable state rather than showing the previous pane under a new row.
      // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- the swap also waits for the terminal in the DOM.
      setActiveSlotId(stagedSlotId)
      setDisplayedPaneKey(swap.paneKey)
      return
    }
    if (swap?.kind === 'settle-visible') {
      setDisplayedPaneKey(swap.paneKey)
    }
  }, [
    selectedHasLiveTab,
    selectedThread,
    stagedPortalReady,
    stagedPortalUnavailable,
    stagedSlotId,
    stagedThread,
    visiblePortalReady,
    visibleThread
  ])

  // Publish before paint to prevent stale-target flashes. The page clears on unmount only; per-change null transitions flash the workspace pane.
  useLayoutEffect(() => {
    setActivityTerminalPortals(portalDescriptors)
  }, [portalDescriptors])

  return {
    selectedThread,
    selectedWorktreeAvailable,
    selectedHasLiveTab,
    visibleThread,
    stagedThread,
    activeSlotId,
    activeTargetEl,
    stagedTargetEl,
    setPrimaryPortalTarget,
    setSecondaryPortalTarget,
    visiblePortalReady,
    visiblePortalUnavailable: visibleStatus === 'unavailable',
    showTerminalLoadingLabel
  }
}
