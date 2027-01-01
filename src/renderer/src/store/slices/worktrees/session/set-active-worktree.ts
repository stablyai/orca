import { leaveStartPage, shownStartPage } from '../../ui/start-page-state'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { projectSnapshot } from '@/store/chunked-snapshot'
import { cancelActiveWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { projectWorktreeTabModelReconciliation } from '../../tabs/tabs-reconciliation'
import { switchRightSidebarWorkspaceState } from '../../right-sidebar/right-sidebar-workspace-memory'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import { moveFocusToRendererBeforeFocusedWebviewHidden } from '@/lib/browser/guest/webview-registry'
import { tabHasLivePty } from '#shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import {
  markInputQuietSchedulerInput,
  scheduleAfterInputQuiet
} from '@/lib/window-activity/input-quiet-scheduler'
import {
  ACTIVE_WORKTREE_TERMINAL_PREP_DELAY_MS,
  ACTIVE_WORKTREE_TERMINAL_PREP_IDLE_TIMEOUT_MS,
  ACTIVE_WORKTREE_TERMINAL_PREP_INPUT_QUIET_MS
} from '../listing/worktree-slice-constants'
import { markWorktreeTabsForActivationSpawn } from '../../tabs/worktree-terminal-tab-respawn'
import {
  isWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { agentHomeHostId } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { resolveActivatedWorktreeSurface } from './active-worktree-surface'
import {
  clearWorktreeSleepIntent,
  forgetTabStoppedBySleep,
  hasWorktreeSleepIntent,
  wasTabStoppedBySleep
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { isHostTerminalCurrentlySlept } from '@/components/terminal-pane/pty-transport/remote-runtime/attachment/host-slept-terminals'
import { parseRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { paneKeyOf } from '#shared/workspace-layout/workspace-layout-model'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import {
  isCurrentTabWindowWorkspace,
  routeWorkspaceSelectionToOwner
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  pendingActivationTerminalPrepCancels,
  shouldDeferActivationTerminalPrep
} from './activation-terminal-prep'
import type { WorktreeSlice } from '../worktree-slice-contract'

function isRemotePtyCurrentlySlept(ptyId: string | null | undefined): boolean {
  const parsed = ptyId ? parseRemoteRuntimePtyId(ptyId) : null
  return Boolean(
    parsed?.environmentId && isHostTerminalCurrentlySlept(parsed.environmentId, parsed.handle)
  )
}

function hasSleptWakeablePane(
  state: AppState,
  worktreeId: string,
  wakeable: readonly TerminalTab[]
): boolean {
  if (hasWorktreeSleepIntent(worktreeId)) {
    return true
  }
  for (const tab of wakeable) {
    if (isRemotePtyCurrentlySlept(tab.ptyId)) {
      return true
    }
    const layout = state.terminalLayoutsByTabId[tab.id]
    if (Object.values(layout?.ptyIdsByLeafId ?? {}).some(isRemotePtyCurrentlySlept)) {
      return true
    }
    for (const leafId of collectLeafIds(layout?.root)) {
      const paneKey = paneKeyOf(tab.id, leafId)
      if (
        state.terminalPaneStartsByPaneKey[paneKey]?.status === 'sleeping' ||
        Boolean(state.agentStatusByPaneKey.get(paneKey)?.paneSleep)
      ) {
        return true
      }
    }
  }
  return false
}

export function createSetActiveWorktree(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['setActiveWorktree'] {
  return (worktreeId, requestedExecutionHostId, options) => {
    // A shared agent's Home is always on its live share's host, whatever host the caller kept.
    const executionHostId =
      (worktreeId
        ? agentHomeHostId(worktreeId, {
            current: requestedExecutionHostId,
            rows: selectFolderWorkspaces(get())
          })
        : null) ?? requestedExecutionHostId
    if (worktreeId && options?.fromOwnerRouting !== true) {
      const hostId =
        executionHostId ?? findKnownWorktreeById(get(), worktreeId, executionHostId)?.hostId
      if (
        !isCurrentTabWindowWorkspace(worktreeId, hostId) &&
        routeWorkspaceSelectionToOwner(worktreeId, hostId)
      ) {
        return false
      }
    }
    const stateTransition = options?.stateTransition?.(get())
    const createdTabIds = new Set(options?.createdTabIds)
    // A tab its caller just created is not asleep: its first bind is new work, not a wake.
    const isWakeable = (tab: { id: string }): boolean => !createdTabIds.has(tab.id)
    if (stateTransition && !stateTransition.activate) {
      if (Object.keys(stateTransition.patch).length > 0) {
        set(stateTransition.patch)
      }
      return false
    }
    if (!worktreeId) {
      cancelActiveWorktreeRemoval()
    }
    const workspaceScope = worktreeId ? parseWorkspaceKey(worktreeId) : null
    const isPersonWorkspace = worktreeId ? isPersonWorkspaceKey(worktreeId) : false
    if (worktreeId && shouldDeferActivationTerminalPrep()) {
      markInputQuietSchedulerInput()
    }

    if (get().activeWorktreeId !== worktreeId) {
      moveFocusToRendererBeforeFocusedWebviewHidden()
    }
    let shouldPrepareTerminalTabs = false
    let openedTabs: readonly { id: string }[] = []
    set((current) => {
      const transitioned = stateTransition
        ? projectSnapshot(current, stateTransition.patch)
        : current
      const reconciliation = worktreeId
        ? projectWorktreeTabModelReconciliation(transitioned, worktreeId)
        : null
      const reconciliationChanged = Boolean(
        reconciliation && Object.keys(reconciliation.patch).length > 0
      )
      const s =
        reconciliation && reconciliationChanged
          ? projectSnapshot(transitioned, reconciliation.patch)
          : transitioned
      const reconciledActiveTabId = reconciliation?.activeRenderableTabId ?? null
      if (!worktreeId) {
        return {
          ...stateTransition?.patch,
          // Why: clearing the selection (sleeping the active workspace) must still save its panel first.
          ...switchRightSidebarWorkspaceState(s, null),
          activeWorktreeId: null,
          activeWorkspaceKey: null,
          activeWorkspaceExecutionHostId: null,
          // Why: clearing/activating a worktree must dismiss the background-creation panel so the user isn't stranded on it.
          activePendingCreationId: options?.keepPendingCreation ? s.activePendingCreationId : null
        }
      }

      const nextActiveWorkspaceKey =
        isWorkspaceKey(worktreeId) || isPersonWorkspaceKey(worktreeId)
          ? worktreeId
          : worktreeWorkspaceKey(worktreeId)
      const worktree = findKnownWorktreeById(s, worktreeId, executionHostId)
      const {
        restoredRightSidebarExplorerView,
        activeFileId,
        activeBrowserTabId,
        activeTabType,
        activeTabId
      } = resolveActivatedWorktreeSurface(
        s,
        worktreeId,
        stateTransition?.preferredActiveUnifiedTabId,
        reconciledActiveTabId
      )

      // Defer prep until input quiet. First activation tags even rehydrated PTYs to suppress click activity; bump generation only for dead tabs or remount kills live shells.
      const skipSpawn = isPersonWorkspace || options?.skipActivationSpawn === true
      const tabs = skipSpawn ? [] : (s.tabsByWorktree[worktreeId ?? ''] ?? [])
      const wakeable = tabs.filter(isWakeable)
      openedTabs = tabs
      const allDead =
        !skipSpawn &&
        worktreeId != null &&
        wakeable.length > 0 &&
        wakeable.every((tab) => !tabHasLivePty(s.ptyIdsByTabId, tab.id))
      // A terminal started while the workspace slept is live; the tabs the sleep stopped still need their remount.
      const stoppedBySleep = wakeable.filter(
        (tab) => wasTabStoppedBySleep(tab.id) && !tabHasLivePty(s.ptyIdsByTabId, tab.id)
      )
      const isFirstActivation =
        !skipSpawn && worktreeId != null && !s.everActivatedWorktreeIds.has(worktreeId)
      const shouldTagTabs =
        !skipSpawn && worktreeId != null && wakeable.length > 0 && isFirstActivation
      // Why: bump generation in the same set() as activation so a dead-transport pane can't go visible-but-dead before remount.
      shouldPrepareTerminalTabs = Boolean(
        !skipSpawn && worktreeId && wakeable.length > 0 && shouldTagTabs && !allDead
      )
      const nextEverActivated = isFirstActivation
        ? new Set([...s.everActivatedWorktreeIds, worktreeId!])
        : s.everActivatedWorktreeIds
      // Why: reselecting the open workspace (link click, agent reveal) must not undo a repo the user just made active.
      const nextActiveRepoId =
        workspaceScope?.type === 'folder' || isPersonWorkspace
          ? null
          : stateTransition || s.activeWorktreeId !== worktreeId
            ? (worktree?.repoId ?? s.activeRepoId)
            : s.activeRepoId
      const tabsByWorktreeUpdate =
        allDead && worktreeId != null
          ? markWorktreeTabsForActivationSpawn(s, worktreeId, { isWakeable, bumpGeneration: true })
          : stoppedBySleep.length > 0
            ? markWorktreeTabsForActivationSpawn(s, worktreeId, {
                isWakeable: (tab) => stoppedBySleep.includes(tab),
                bumpGeneration: true
              })
            : {}

      const nextActiveTabTypeByWorktree =
        s.activeTabTypeByWorktree[worktreeId] === activeTabType
          ? s.activeTabTypeByWorktree
          : { ...s.activeTabTypeByWorktree, [worktreeId]: activeTabType }
      // Opt-in: remember each workspace's right sidebar panel across switches; empty unless enabled.
      // Why: leaving a bot page keeps its pre-bot panel memory unless the destination is a plain workspace.
      const nextIsBotPage = Boolean(
        selectBotsEnabled(s) &&
          resolveWorkspaceAgent(readBots(), worktreeId, executionHostId ?? undefined)
      )
      const rightSidebarSwitch = switchRightSidebarWorkspaceState(s, worktreeId, { nextIsBotPage })
      const hasStateChange =
        s.activeWorktreeId !== worktreeId ||
        s.activeWorkspaceKey !== nextActiveWorkspaceKey ||
        s.activeWorkspaceExecutionHostId !== (executionHostId ?? null) ||
        // Why: a pending-creation panel can show over the prior worktree; a non-null activePendingCreationId counts as a change.
        s.activePendingCreationId !== null ||
        (!isAutomaticWorkspaceOpen() && shownStartPage(s.startPages) !== undefined) ||
        s.activeFileId !== activeFileId ||
        s.activeBrowserTabId !== activeBrowserTabId ||
        s.activeTabType !== activeTabType ||
        s.rightSidebarExplorerView !== restoredRightSidebarExplorerView ||
        Object.keys(rightSidebarSwitch).length > 0 ||
        s.activeTabId !== activeTabId ||
        nextActiveTabTypeByWorktree !== s.activeTabTypeByWorktree ||
        nextEverActivated !== s.everActivatedWorktreeIds ||
        nextActiveRepoId !== s.activeRepoId ||
        allDead ||
        stoppedBySleep.length > 0 ||
        reconciliationChanged ||
        stateTransition !== undefined
      if (!hasStateChange) {
        // Why: preserve the root Zustand reference on a no-op re-activation so session persistence/runtime sync don't fan out.
        return current
      }

      return {
        ...stateTransition?.patch,
        ...reconciliation?.patch,
        activeRepoId: nextActiveRepoId,
        activeWorktreeId: worktreeId,
        activeWorkspaceKey: nextActiveWorkspaceKey,
        activeWorkspaceExecutionHostId: executionHostId ?? null,
        activePendingCreationId: null,
        // The user left for this workspace; one Orca picked changes only what lies under the page.
        startPages: isAutomaticWorkspaceOpen() ? s.startPages : leaveStartPage(s.startPages),
        activeFileId,
        activeBrowserTabId,
        activeTabType,
        activeTabTypeByWorktree: nextActiveTabTypeByWorktree,
        rightSidebarExplorerView: restoredRightSidebarExplorerView,
        ...rightSidebarSwitch,
        activeTabId,
        everActivatedWorktreeIds: nextEverActivated,
        ...tabsByWorktreeUpdate
      }
    })

    // Activation explicitly wakes (null only clears selection for sleep); clear intent after remount-generation update so waiting panes connect once.
    clearWorktreeSleepIntent(worktreeId)
    openedTabs.forEach((tab) => forgetTabStoppedBySleep(tab.id))

    if (worktreeId && shouldPrepareTerminalTabs) {
      const prepareTerminalTabs = (): void => {
        pendingActivationTerminalPrepCancels.delete(worktreeId)
        set((s) => {
          if (s.activeWorktreeId !== worktreeId) {
            return s
          }
          const tabs = s.tabsByWorktree[worktreeId] ?? []
          const wakeable = tabs.filter(isWakeable)
          if (wakeable.length === 0) {
            return s
          }
          const allDead = wakeable.every((tab) => !tabHasLivePty(s.ptyIdsByTabId, tab.id))
          // Why: a workspace slept after activation must not remount and self-wake, while non-sleep deaths still recover.
          if (allDead && hasSleptWakeablePane(s, worktreeId, wakeable)) {
            return s
          }
          return markWorktreeTabsForActivationSpawn(s, worktreeId, {
            isWakeable,
            bumpGeneration: allDead
          })
        })
      }

      const cancelExistingPrep = pendingActivationTerminalPrepCancels.get(worktreeId)
      if (cancelExistingPrep) {
        cancelExistingPrep()
      }
      if (shouldDeferActivationTerminalPrep()) {
        pendingActivationTerminalPrepCancels.set(
          worktreeId,
          scheduleAfterInputQuiet(prepareTerminalTabs, {
            delayMs: ACTIVE_WORKTREE_TERMINAL_PREP_DELAY_MS,
            quietMs: ACTIVE_WORKTREE_TERMINAL_PREP_INPUT_QUIET_MS,
            idleTimeoutMs: ACTIVE_WORKTREE_TERMINAL_PREP_IDLE_TIMEOUT_MS
          })
        )
      } else {
        prepareTerminalTabs()
      }
    }

    // Why: activation is explicit enough to revalidate PR state now; the coordinator still coalesces and rate-guards.
    if (worktreeId && workspaceScope?.type !== 'folder' && !isPersonWorkspace) {
      get().refreshGitHubForWorktreeIfStale(worktreeId)
    }

    return true
  }
}
