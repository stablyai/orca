import type { TerminalProbeHold } from './terminal-provider-probe-holds'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '../../../store/index'
import {
  BACKGROUND_MOUNT_TERMINAL_WORKTREE_EVENT,
  type BackgroundMountTerminalWorktreeDetail
} from '@/constants/terminal'
import { useActiveTerminalRepair } from './use-active-terminal-repair'
import { scheduleBackgroundTerminalWorktreeMeasure } from './background-terminal-worktree-visibility'
import {
  applyBackgroundMountTabRestriction,
  BackgroundMountTabOwners,
  revealActivationDeferredTabs,
  takeAllPendingBackgroundTerminalWorktreeMounts,
  takePendingBackgroundTerminalWorktreeMount
} from '@/store/terminals/mounting/background-terminal-worktree-mount'
import type { StartupTerminalTabHold } from './startup-terminal-tab-hold'
import type { TerminalPrewarmStage } from '../worktree-prewarm/terminal-worktree-prewarm'
import {
  combineTerminalWorktreeParkIds,
  useManualTerminalWorktreeParking
} from '../../terminal-pane/parking/lifecycle/use-manual-terminal-worktree-parking'
import type { TerminalEditorCloseController } from '../workspace-files/use-terminal-editor-close-dialog-actions'

export function useTerminalParkingFoundation(controller: TerminalEditorCloseController) {
  const {
    activeTabId,
    activeTabIdByWorktree,
    activeTabType,
    activeView,
    closeDialogDebounceTimersRef,
    measurableBackgroundWorktreeIdsRef,
    mountedWorktreeIdsRef,
    renderedActiveWorktreeId,
    setActiveTab,
    tabs,
    terminalWorktreeParkingTimersRef
  } = controller

  useActiveTerminalRepair({
    activeTabId,
    activeTabType,
    setActiveTab,
    tabs,
    activeTabIdByWorktree,
    renderedActiveWorktreeId
  })

  const measurableBackgroundWorktreeTimersRef = useRef(new Map<string, number>())
  const [backgroundMountRevision, setBackgroundMountRevision] = useState(0)
  const [parkedTerminalWorktreeIds, setParkedTerminalWorktreeIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const manuallyParkedTerminalWorktreeIds = useManualTerminalWorktreeParking({
    activeView,
    renderedActiveWorktreeId
  })
  const effectiveParkedTerminalWorktreeIds = useMemo(
    () =>
      combineTerminalWorktreeParkIds(parkedTerminalWorktreeIds, manuallyParkedTerminalWorktreeIds),
    [manuallyParkedTerminalWorktreeIds, parkedTerminalWorktreeIds]
  )
  const [forceParkedTerminalWorktreeIds, setForceParkedTerminalWorktreeIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  const [evictionExemptTerminalTabIds, setEvictionExemptTerminalTabIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  const parkedCaptureDoneRef = useRef(new Set<string>())
  const backgroundMountTabIdsByWorktreeRef = useRef<Map<string, ReadonlySet<string>>>(
    new BackgroundMountTabOwners()
  )
  const activationDeferredMountTabIdsByWorktreeRef = useRef<Map<string, ReadonlySet<string>>>(
    new BackgroundMountTabOwners()
  )
  const probeHoldsByWorktreeRef = useRef(new Map<string, TerminalProbeHold>())
  const lastActivationWorktreeIdRef = useRef<string | null>(null)
  const prewarmLeasesRef = useRef(new Map<string, TerminalPrewarmStage>())
  const startupTerminalTabHoldRef = useRef<StartupTerminalTabHold | null>(null)
  // Cold activation runs during render; return its count into a ref instead of triggering a render-phase state update.
  const activationDeferralPlanRevisionRef = useRef(0)

  useEffect(() => {
    const timers = measurableBackgroundWorktreeTimersRef.current
    const closeDialogDebounceTimers = closeDialogDebounceTimersRef.current
    const applyBackgroundMount = (detail: BackgroundMountTerminalWorktreeDetail): void => {
      const worktreeId = detail.worktreeId
      const hold = probeHoldsByWorktreeRef.current.get(worktreeId)
      if (hold) {
        if (detail.tabIds) {
          for (const id of detail.tabIds) {
            hold.tabIds.delete(id)
          }
        } else {
          probeHoldsByWorktreeRef.current.delete(worktreeId)
        }
      }
      applyBackgroundMountTabRestriction(
        backgroundMountTabIdsByWorktreeRef.current,
        mountedWorktreeIdsRef.current,
        worktreeId,
        detail.tabIds
      )
      const worktreeTabIds = (useAppStore.getState().tabsByWorktree[worktreeId] ?? []).map(
        (tab) => tab.id
      )
      revealActivationDeferredTabs({
        restrictions: backgroundMountTabIdsByWorktreeRef.current,
        deferredMountTabIdsByWorktree: activationDeferredMountTabIdsByWorktreeRef.current,
        worktreeId,
        allTabIds: worktreeTabIds,
        immediateTabIds: new Set(detail.tabIds ?? worktreeTabIds)
      })
      scheduleBackgroundTerminalWorktreeMeasure({
        mountedWorktreeIds: mountedWorktreeIdsRef.current,
        measurableBackgroundWorktreeIds: measurableBackgroundWorktreeIdsRef.current,
        timers,
        worktreeId,
        onRevision: () => setBackgroundMountRevision((revision) => revision + 1),
        setTimeoutFn: window.setTimeout,
        clearTimeoutFn: window.clearTimeout
      })
    }
    const onBackgroundMountTerminalWorktree = (event: Event): void => {
      const customEvent = event as CustomEvent<BackgroundMountTerminalWorktreeDetail>
      const worktreeId = customEvent.detail?.worktreeId
      const pending = takePendingBackgroundTerminalWorktreeMount(worktreeId)
      const detail = pending ?? customEvent.detail
      if (detail?.worktreeId) {
        applyBackgroundMount(detail)
      }
    }
    window.addEventListener(
      BACKGROUND_MOUNT_TERMINAL_WORKTREE_EVENT,
      onBackgroundMountTerminalWorktree as EventListener
    )
    for (const pending of takeAllPendingBackgroundTerminalWorktreeMounts()) {
      applyBackgroundMount(pending)
    }
    return () => {
      window.removeEventListener(
        BACKGROUND_MOUNT_TERMINAL_WORKTREE_EVENT,
        onBackgroundMountTerminalWorktree as EventListener
      )
      for (const timer of timers.values()) {
        window.clearTimeout(timer)
      }
      timers.clear()
      for (const timer of closeDialogDebounceTimers) {
        window.clearTimeout(timer)
      }
      closeDialogDebounceTimers.clear()
    }
  }, [closeDialogDebounceTimersRef, measurableBackgroundWorktreeIdsRef, mountedWorktreeIdsRef])

  useEffect(() => {
    const timers = terminalWorktreeParkingTimersRef.current
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer)
      }
      timers.clear()
    }
  }, [terminalWorktreeParkingTimersRef])

  return {
    measurableBackgroundWorktreeTimersRef,
    backgroundMountRevision,
    setBackgroundMountRevision,
    parkedTerminalWorktreeIds,
    setParkedTerminalWorktreeIds,
    manuallyParkedTerminalWorktreeIds,
    effectiveParkedTerminalWorktreeIds,
    forceParkedTerminalWorktreeIds,
    setForceParkedTerminalWorktreeIds,
    evictionExemptTerminalTabIds,
    setEvictionExemptTerminalTabIds,
    parkedCaptureDoneRef,
    backgroundMountTabIdsByWorktreeRef,
    activationDeferredMountTabIdsByWorktreeRef,
    probeHoldsByWorktreeRef,
    lastActivationWorktreeIdRef,
    prewarmLeasesRef,
    startupTerminalTabHoldRef,
    activationDeferralPlanRevisionRef
  }
}

export type TerminalParkingFoundation = TerminalEditorCloseController &
  ReturnType<typeof useTerminalParkingFoundation>
