import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import {
  liveTabTitleStoreFor,
  readLiveRuntimePaneTitlesRecord
} from '@/store/keyed-subscriptions/live-tab-title-store'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  subscribeAppStoreWithStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  subscribeStructuredChatTabNames,
  getStructuredChatTabNames
} from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { beginWorkspaceNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import {
  buildDashboardSnapshot,
  type DashboardSnapshotState
} from '../snapshot/build-dashboard-snapshot'
import { createDashboardSnapshotReuse } from '../snapshot/dashboard-snapshot-reuse'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

// Throttle cross-worktree snapshot rebuilds to 4Hz during agent-status bursts.
const PUBLISH_THROTTLE_MS = 250
const loadDashboardReveal = () => import('../navigation/reveal-dashboard-agent')

/** Compare immutable icon references before recloning data URLs; unchanged maps can otherwise resend megabytes at 4Hz. */
export function repoIconsUnchanged(
  next: Record<string, RepoIcon | null>,
  previous: Record<string, RepoIcon | null> | null
): boolean {
  if (!previous) {
    return false
  }
  const nextIds = Object.keys(next)
  if (nextIds.length !== Object.keys(previous).length) {
    return false
  }
  return nextIds.every((id) => id in previous && next[id] === previous[id])
}

type DashboardSnapshotWatchState = Omit<DashboardSnapshotState, 'runtimeStatusByEnvironmentId'> &
  Pick<AppState, 'agentStatusEpoch'>

export function dashboardSnapshotInputsChanged(
  state: DashboardSnapshotWatchState,
  previousState: DashboardSnapshotWatchState
): boolean {
  return (
    state.activeWorktreeId !== previousState.activeWorktreeId ||
    state.activeWorkspaceExecutionHostId !== previousState.activeWorkspaceExecutionHostId ||
    state.repos !== previousState.repos ||
    selectWorktreesByRepo(state) !== selectWorktreesByRepo(previousState) ||
    state.tabsByWorktree !== previousState.tabsByWorktree ||
    state.unifiedTabsByWorktree !== previousState.unifiedTabsByWorktree ||
    state.migrationUnsupportedByPtyId !== previousState.migrationUnsupportedByPtyId ||
    state.runtimeAgentOrchestrationByPaneKey !== previousState.runtimeAgentOrchestrationByPaneKey ||
    state.remoteAgentOrchestrationByHost !== previousState.remoteAgentOrchestrationByHost ||
    state.terminalLayoutsByTabId !== previousState.terminalLayoutsByTabId ||
    state.ptyIdsByTabId !== previousState.ptyIdsByTabId ||
    state.runtimePaneTitlesByTabId !== previousState.runtimePaneTitlesByTabId ||
    state.acknowledgedAgentsByPaneKey !== previousState.acknowledgedAgentsByPaneKey ||
    state.hostedReviewCache !== previousState.hostedReviewCache ||
    state.prCache !== previousState.prCache ||
    // Why: settings controls idle visibility and generated conversation names.
    state.settings !== previousState.settings ||
    state.workspaceStatuses !== previousState.workspaceStatuses ||
    // Relay live hooks directly; rebuild snapshots for host-profile changes too, since idle boards may have no later event to correct stale byte routing.
    state.sshConnectionStates !== previousState.sshConnectionStates ||
    state.sshStateByEnvironment !== previousState.sshStateByEnvironment ||
    state.paneForegroundAgentByPaneKey !== previousState.paneForegroundAgentByPaneKey ||
    state.detectedWorktreesByRepo !== previousState.detectedWorktreesByRepo ||
    // Folder workspace ownership uses folderWorkspaces/projectGroups rather than git-worktree rows.
    state.folderWorkspaces !== previousState.folderWorkspaces ||
    state.projectGroups !== previousState.projectGroups ||
    state.sshTargetLabels !== previousState.sshTargetLabels ||
    state.restoredRuntimeHostIdByWorkspaceSessionKey !==
      previousState.restoredRuntimeHostIdByWorkspaceSessionKey ||
    state.runtimeEnvironments !== previousState.runtimeEnvironments ||
    state.runtimeEnvironmentCatalogHydrated !== previousState.runtimeEnvironmentCatalogHydrated ||
    state.removedRuntimeEnvironmentIds !== previousState.removedRuntimeEnvironmentIds
  )
}

/** Keep subscription outside the effect to avoid react-doctor’s cleanup false positive; callers must invoke the returned disposer. */
export function watchSnapshotInputs(onChanged: () => void): () => void {
  const stopNames = subscribeStructuredChatTabNames(onChanged)
  const stopLiveTitles = liveTabTitleStoreFor(useAppStore).subscribeAny((_ids, source) => {
    if (source === 'live') {
      onChanged()
    }
  })
  const unsubscribeStore = subscribeAppStoreWithStatuses(
    (state, previousState, statuses, previousStatuses) => {
      // Why: unrelated high-frequency store writes must not rebuild a cross-worktree snapshot.
      if (statuses !== previousStatuses || dashboardSnapshotInputsChanged(state, previousState)) {
        onChanged()
      }
    }
  )
  return () => {
    stopNames()
    stopLiveTitles()
    unsubscribeStore()
  }
}

/** Mount once in main to publish snapshots only while pop-out is open and handle relayed pane-reveal requests. */
export function useDashboardPopoutBridge(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    const unsubscribe = window.api.dashboard.onRevealAgent(async (args) => {
      try {
        const { executionHostId, isLive } = workspaceRevealTarget(
          useAppStore.getState,
          args,
          controller.signal
        )
        const isCurrent = beginWorkspaceNavigation(() => isLive(args.tabId))
        const { revealDashboardAgent } = await loadChunkWithRetry(loadDashboardReveal, {
          reloadKey: 'reveal-dashboard-agent',
          canRecover: isCurrent
        })
        if (isCurrent()) {
          revealDashboardAgent({ ...args, executionHostId })
        }
      } catch (error) {
        console.error('Failed to reveal dashboard agent', error)
      }
    })
    return () => {
      controller.abort()
      unsubscribe()
    }
  }, [enabled])

  // Apply shared read acknowledgments here; optional IPC tolerates dev-HMR preload skew until restart.
  useEffect(() => {
    if (!enabled) {
      return
    }
    return window.api.dashboard.onAckAgent?.((paneKey, intent) => {
      useAppStore.getState().acknowledgeAgents([paneKey], undefined, intent)
    })
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      return
    }
    let open = false
    let disposed = false
    let unsubscribeStore: (() => void) | null = null
    let trailingTimer: ReturnType<typeof setTimeout> | null = null
    const reuse = createDashboardSnapshotReuse()
    let lastPublishAt = 0
    let lastPublishedRepoIcons: Record<string, RepoIcon | null> | null = null

    // Force icons for new/requesting windows; throttle-time omissions retain their map. Cache worktree rows per bridge lifecycle.
    const publishNow = (withIcons: boolean): void => {
      lastPublishAt = Date.now()
      const state = useAppStore.getState()
      const snapshot = buildDashboardSnapshot(
        {
          ...state,
          runtimePaneTitlesByTabId: readLiveRuntimePaneTitlesRecord(state.runtimePaneTitlesByTabId),
          runtimeStatusByEnvironmentId: readRuntimeStatuses(),
          chatNames: getStructuredChatTabNames()
        },
        lastPublishAt,
        { reuse }
      )
      const icons = snapshot.repoIconsByRepoId ?? {}
      if (!withIcons && repoIconsUnchanged(icons, lastPublishedRepoIcons)) {
        const { repoIconsByRepoId: _omitted, ...withoutIcons } = snapshot
        void window.api.dashboard.publishSnapshot(withoutIcons)
        return
      }
      lastPublishedRepoIcons = icons
      void window.api.dashboard.publishSnapshot(snapshot)
    }

    // Leading + trailing throttle so the first change paints immediately and
    // bursts collapse into one trailing publish.
    const publishThrottled = (): void => {
      if (!open || disposed) {
        return
      }
      const elapsed = Date.now() - lastPublishAt
      if (elapsed >= PUBLISH_THROTTLE_MS) {
        if (trailingTimer) {
          clearTimeout(trailingTimer)
          trailingTimer = null
        }
        publishNow(false)
        return
      }
      if (!trailingTimer) {
        trailingTimer = setTimeout(() => {
          trailingTimer = null
          if (open && !disposed) {
            publishNow(false)
          }
        }, PUBLISH_THROTTLE_MS - elapsed)
      }
    }

    const setOpen = (next: boolean): void => {
      if (next === open || disposed) {
        return
      }
      open = next
      if (open) {
        void loadDashboardReveal().catch(() => undefined)
        if (!unsubscribeStore) {
          const stopInputs = watchSnapshotInputs(publishThrottled)
          const stopStatuses = useAppStore.getState().subscribeAgentStatusChanges((changes) => {
            if (
              changes.some(
                ({ previous, current }) =>
                  previous?.terminalResumeEligible === false ||
                  current?.terminalResumeEligible === false
              )
            ) {
              publishThrottled()
            }
          })
          unsubscribeStore = () => {
            stopInputs()
            stopStatuses()
          }
        }
        publishNow(true)
      } else {
        unsubscribeStore?.()
        unsubscribeStore = null
        if (trailingTimer) {
          clearTimeout(trailingTimer)
          trailingTimer = null
        }
      }
    }

    const offOpenChanged = window.api.dashboard.onPopoutOpenChanged((next) => setOpen(next))
    // Popout mount asks for a fresh snapshot (its cached one may be stale).
    const offRequested = window.api.dashboard.onSnapshotRequested(() => {
      if (open) {
        publishNow(true)
      }
    })
    // Recover an already-open pop-out after the main renderer reloads.
    void window.api.dashboard.getPopoutOpen().then((isOpen) => {
      if (!disposed && isOpen) {
        setOpen(true)
      }
    })

    return () => {
      disposed = true
      offOpenChanged?.()
      offRequested?.()
      unsubscribeStore?.()
      if (trailingTimer) {
        clearTimeout(trailingTimer)
      }
    }
  }, [enabled])
}
