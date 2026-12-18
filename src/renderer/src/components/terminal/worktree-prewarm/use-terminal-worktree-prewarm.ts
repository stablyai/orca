import { useEffect, useLayoutEffect, useRef } from 'react'
import { invalidateTerminalParkingInputs } from '../../terminal-pane/parking/terminal-parking-input-events'
import { useAppStore } from '@/store'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { hasRegisteredRuntimeTerminalTab } from '../../../runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import '../../terminal-pane/parking/output-watchers/terminal-parked-tab-watchers'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { canAdmitTerminalTabsForStartup } from '../workspace-mounting/background-terminal-worktree-mount'
import {
  getTerminalPrewarmWorktrees,
  setHeldTerminalPrewarmWorktrees,
  planTerminalPrewarmTabMount,
  subscribeTerminalPrewarmWorktrees,
  undoTerminalPrewarmNarrowing,
  areTabSessionsConfirmed,
  createDeferredNarrowingUndo,
  type TerminalPrewarmNarrowing
} from './terminal-worktree-prewarm'
import { TERMINAL_TAB_COLD_PARK_DELAY_MS } from '../../terminal-pane/parking/retention/terminal-hidden-view-parking'
import type { TerminalColdActivationController } from '../workspace-mounting/terminal-cold-activation'
import { holdHoveredWebglBacking } from '@/lib/pane-manager/terminal-rendering/hidden-worktree-webgl-budget'
import { getRetainedWorkspaceTerminalSurfaces } from './terminal-worktree-retained-frames'
import {
  resolveReattachPtyIds,
  scheduleTerminalPrewarm,
  selectRevealTerminalTabIds,
  selectSleepingTabIds
} from './terminal-worktree-prewarm-targets'

// Lets the parking pass re-park siblings once the cool-down ends, before the narrowing lifts.
const NARROWING_UNDO_MARGIN_MS = 1000

type PrewarmLease = {
  cancelNextStage: (() => void) | null
  // Hovered leases stay laid out for the press; neighbor-only leases settle hidden once warm.
  hovered: boolean
  releaseBacking?: () => void
  /** Set when the lease narrowed a live, unrestricted mount; release hands those panes back. */
  narrowedLiveMount: TerminalPrewarmNarrowing | null
}

/**
 * Hold prewarmed workspaces' revealable terminals mounted so a switch reveals them at hot cost.
 * Hover keeps its target laid out; a neighbor is mounted, laid out and warmed once, then hidden but kept unparked.
 */
export function useTerminalWorktreePrewarm(controller: TerminalColdActivationController): void {
  const controllerRef = useRef(controller)
  const cancelOnActivation = useRef<((worktreeId: string) => void) | null>(null)
  useLayoutEffect(() => {
    controllerRef.current = controller
    if (controller.renderedActiveWorktreeId) {
      cancelOnActivation.current?.(controller.renderedActiveWorktreeId)
    }
  })

  useEffect(() => {
    const leases = new Map<string, PrewarmLease>()
    const narrowingUndo = createDeferredNarrowingUndo({
      // Outlast the tab cold-park cool-down that ending this lease's measurement starts.
      delayMs: TERMINAL_TAB_COLD_PARK_DELAY_MS + NARROWING_UNDO_MARGIN_MS,
      undo: (worktreeId, narrowing) => {
        const c = controllerRef.current
        undoTerminalPrewarmNarrowing({
          restrictions: c.backgroundMountTabIdsByWorktreeRef.current,
          deferredMountTabIdsByWorktree: c.activationDeferredMountTabIdsByWorktreeRef.current,
          worktreeId,
          narrowing,
          isActivated:
            c.renderedActiveWorktreeId === worktreeId ||
            c.lastActivationWorktreeIdRef.current === worktreeId
        })
        bumpRevision(worktreeId)
      },
      remainingHoldMs: (worktreeId) => {
        const c = controllerRef.current
        // Another mount's measurement ends with its own cool-down, during which tab parking is off.
        if (
          c.measurableBackgroundWorktreeIdsRef.current.has(worktreeId) ||
          c.measuringTerminalWorktreeIdsRef.current.has(worktreeId)
        ) {
          return TERMINAL_TAB_COLD_PARK_DELAY_MS + NARROWING_UNDO_MARGIN_MS
        }
        const cooldownUntilMs = c.terminalWorktreeParkCooldownUntilRef.current.get(worktreeId)
        return cooldownUntilMs === undefined
          ? null
          : cooldownUntilMs + NARROWING_UNDO_MARGIN_MS - Date.now()
      }
    })
    const bumpRevision = (worktreeId: string): void => {
      invalidateTerminalParkingInputs(worktreeId)
      controllerRef.current.setBackgroundMountRevision((revision) => revision + 1)
    }

    const stopMeasuring = (worktreeId: string): void => {
      const c = controllerRef.current
      c.prewarmLeasesRef.current.delete(worktreeId)
      if (!c.measurableBackgroundWorktreeTimersRef.current.has(worktreeId)) {
        c.measurableBackgroundWorktreeIdsRef.current.delete(worktreeId)
        // Skip the post-measure cool-down: ordinary parking (or the neighbor exemption) decides from here.
        c.measuringTerminalWorktreeIdsRef.current.delete(worktreeId)
      }
      bumpRevision(worktreeId)
    }

    cancelOnActivation.current = (worktreeId) => {
      const lease = leases.get(worktreeId)
      if (lease?.cancelNextStage) {
        lease.cancelNextStage()
        lease.cancelNextStage = null
        stopMeasuring(worktreeId)
      }
    }

    const startMeasuring = (worktreeId: string, lease: PrewarmLease, stage: 'mount' | 'layout') => {
      lease.cancelNextStage?.()
      controllerRef.current.measurableBackgroundWorktreeIdsRef.current.add(worktreeId)
      lease.cancelNextStage = scheduleTerminalPrewarm(
        stage,
        (next) => {
          controllerRef.current.prewarmLeasesRef.current.set(worktreeId, next)
          bumpRevision(worktreeId)
        },
        () => {
          lease.cancelNextStage = null
          if (!lease.hovered) {
            stopMeasuring(worktreeId)
          }
        }
      )
    }

    const warmRetainedOrMeasure = (worktreeId: string, lease: PrewarmLease): void => {
      const surfaces = getRetainedWorkspaceTerminalSurfaces(worktreeId)
      if (!surfaces) {
        startMeasuring(worktreeId, lease, 'layout')
      } else if (lease.hovered) {
        lease.releaseBacking = holdHoveredWebglBacking(surfaces)
      }
    }

    const release = (worktreeId: string, lease: PrewarmLease): void => {
      lease.cancelNextStage?.()
      lease.releaseBacking?.()
      leases.delete(worktreeId)
      if (lease.narrowedLiveMount) {
        narrowingUndo.schedule(worktreeId, lease.narrowedLiveMount)
      }
      stopMeasuring(worktreeId)
    }

    // Liveness checks in flight; a newer request or a release for the worktree invalidates the older answer.
    const livenessChecks = new Map<string, symbol>()

    /** `confirmedTabIds` is undefined until the daemon has answered for the tabs this lease would reattach. */
    const lease = (
      worktreeId: string,
      hovered: boolean,
      confirmedPtyIdsByTabId?: ReadonlyMap<string, ReadonlySet<string>>
    ): void => {
      const c = controllerRef.current
      if (
        // Without hidden-view parking nothing unmounts a released lease, so prewarm would pin every target.
        !c.terminalParkingEnabled ||
        // The active workspace and other grid view members are on screen with every tab mounted.
        c.visibleWorkspaceIds.includes(worktreeId) ||
        !c.workspaceSurfaceIdSet.has(worktreeId) ||
        // Until startup publishes PTY ownership, a hidden mount could duplicate shells.
        !canAdmitTerminalTabsForStartup(c)
      ) {
        return
      }
      narrowingUndo.flush(worktreeId)
      const state = useAppStore.getState()
      // Restricting the surface drops its emulator overlay and loses the simulator's local state.
      if (
        (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
          (tab) => tab.contentType === 'simulator'
        )
      ) {
        return
      }
      const mounted = c.mountedWorktreeIdsRef.current.has(worktreeId)
      const restrictions = c.backgroundMountTabIdsByWorktreeRef.current
      const parked = c.effectiveParkedTerminalWorktreeIds.has(worktreeId)
      // A retained surface can hold individually parked tabs; measuring bypasses tab parking, so admit only what the reveal needs.
      const hasNonLiveTab = (state.tabsByWorktree[worktreeId] ?? []).some(
        (tab) => !hasRegisteredRuntimeTerminalTab(tab.id, worktreeId)
      )
      const needsTabPlan = !mounted || restrictions.has(worktreeId) || parked || hasNonLiveTab
      // Narrowing a live unrestricted mount is temporary (undone on release).
      const narrowsLiveMount = mounted && !restrictions.has(worktreeId) && !parked && hasNonLiveTab
      let narrowedLiveMount: PrewarmLease['narrowedLiveMount'] = null
      if (needsTabPlan) {
        const sleepingTabIds = selectSleepingTabIds(state, worktreeId)
        const tabs = state.tabsByWorktree[worktreeId] ?? []
        const revealTabIds = selectRevealTerminalTabIds(state, worktreeId)
        const isTabLive = (tabId: string): boolean =>
          hasRegisteredRuntimeTerminalTab(tabId, worktreeId)
        const isTabRestorable = (tab: TerminalTab): boolean =>
          canWatcherCoverParkedTerminalTab(worktreeId, tab)
        if (confirmedPtyIdsByTabId === undefined) {
          const reattachTabs = tabs.filter(
            (tab) =>
              revealTabIds.has(tab.id) &&
              tab.ptyId !== null &&
              !isTabLive(tab.id) &&
              !sleepingTabIds.has(tab.id) &&
              isTabRestorable(tab)
          )
          if (reattachTabs.length > 0) {
            confirmSessionsThenLease(worktreeId, reattachTabs)
            return
          }
        }
        const plan = planTerminalPrewarmTabMount({
          tabs,
          revealTabIds,
          isTabLive,
          isTabRestorable,
          isTabSleeping: (tabId) => sleepingTabIds.has(tabId),
          isSessionConfirmedLive: (tab) =>
            areTabSessionsConfirmed(
              resolveReattachPtyIds(tab, state),
              confirmedPtyIdsByTabId?.get(tab.id)
            )
        })
        if (!plan) {
          return
        }
        restrictions.set(worktreeId, plan.allowedTabIds)
        const deferred = c.activationDeferredMountTabIdsByWorktreeRef.current
        if (narrowsLiveMount) {
          const alreadyDeferred = deferred.get(worktreeId)
          narrowedLiveMount = {
            allowedTabIds: plan.allowedTabIds,
            deferredTabIds: new Set(
              [...plan.deferredTabIds].filter((tabId) => !alreadyDeferred?.has(tabId))
            )
          }
        }
        const nextDeferred = new Set([...(deferred.get(worktreeId) ?? []), ...plan.deferredTabIds])
        for (const tabId of plan.allowedTabIds) {
          nextDeferred.delete(tabId)
        }
        if (nextDeferred.size > 0) {
          deferred.set(worktreeId, nextDeferred)
        } else {
          deferred.delete(worktreeId)
        }
        c.mountedWorktreeIdsRef.current.add(worktreeId)
      }
      const next: PrewarmLease = { cancelNextStage: null, hovered, narrowedLiveMount }
      leases.set(worktreeId, next)
      if (needsTabPlan) {
        startMeasuring(worktreeId, next, 'mount')
        return
      }
      warmRetainedOrMeasure(worktreeId, next)
    }

    const confirmSessionsThenLease = (worktreeId: string, tabs: readonly TerminalTab[]): void => {
      const token = Symbol(worktreeId)
      livenessChecks.set(worktreeId, token)
      const state = useAppStore.getState()
      void Promise.all(
        tabs.map(async (tab) => {
          // Mounting reconnects every leaf, so each leaf's session must be live, not just the tab's.
          const ptyIds = resolveReattachPtyIds(tab, state)
          const answers = await Promise.all(
            ptyIds.map((ptyId) => window.api.pty.hasPty(ptyId).catch(() => null))
          )
          // Only an authoritative true counts: null (unknown, remote runtime) must not authorize a reattach.
          const confirmed = new Set(ptyIds.filter((_ptyId, index) => answers[index] === true))
          return [tab.id, confirmed] as const
        })
      ).then((confirmedByTab) => {
        if (livenessChecks.get(worktreeId) !== token) {
          return
        }
        livenessChecks.delete(worktreeId)
        const clients = getTerminalPrewarmWorktrees().get(worktreeId)
        if (!clients || leases.has(worktreeId)) {
          return
        }
        // The second pass re-resolves each tab's leaves; any change since the check fails confirmation.
        lease(worktreeId, clients.has('hover'), new Map(confirmedByTab))
        setHeldTerminalPrewarmWorktrees(leases.keys())
      })
    }

    const sync = (): void => {
      const wanted = getTerminalPrewarmWorktrees()
      for (const [worktreeId, existing] of Array.from(leases)) {
        if (!wanted.has(worktreeId)) {
          release(worktreeId, existing)
        }
      }
      for (const worktreeId of Array.from(livenessChecks.keys())) {
        if (!wanted.has(worktreeId)) {
          livenessChecks.delete(worktreeId)
        }
      }
      for (const [worktreeId, clients] of wanted) {
        const hovered = clients.has('hover')
        const existing = leases.get(worktreeId)
        if (!existing) {
          lease(worktreeId, hovered)
        } else if (hovered !== existing.hovered) {
          existing.releaseBacking?.()
          existing.releaseBacking = undefined
          existing.hovered = hovered
          if (hovered) {
            warmRetainedOrMeasure(worktreeId, existing)
          } else if (existing.cancelNextStage === null) {
            stopMeasuring(worktreeId)
          }
        }
      }
      // Lease membership invalidates only the workspaces whose parking exemption changed.
      setHeldTerminalPrewarmWorktrees(leases.keys())
    }
    sync()
    const unsubscribe = subscribeTerminalPrewarmWorktrees(sync)
    return () => {
      unsubscribe()
      cancelOnActivation.current = null
      livenessChecks.clear()
      for (const [worktreeId, existing] of Array.from(leases)) {
        release(worktreeId, existing)
      }
      // After the releases above: they schedule undos against refs this unmount is discarding.
      narrowingUndo.cancelAll()
      setHeldTerminalPrewarmWorktrees([])
    }
  }, [])
}
