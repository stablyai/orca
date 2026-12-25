import { collectPtyIdsForTab } from '../../../terminals/retirement/terminal-tab-retirement'
import { retireRemovedWorktreeTerminalNotices } from '../../../terminals/retirement/terminal-notice-removal'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeCatalogVersion } from '../../../../../../shared/worktree/catalog/catalog-version'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'
import {
  cleanupEphemeralVmRuntimesForDeleted,
  type PairedWorkspaceVmCleanup
} from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { forgetAgentStartupDeliveriesForTabs } from '@/lib/agent-session/launch/startup/agent-startup-delivery-guards'
import { forgetForegroundTerminalTabs } from '@/store/terminals/parking/foreground-terminal-tabs'
import { forgetNativeChatCliForkOriginsForWorktree } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'
import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { disposeRemovedWorktreeParkedTerminalWatchers } from '../../../../components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { detachedHeadAutoDerivedDisplayNames } from '../metadata/detached-head-display-name'
import { applyRemoveWorktreeSuccessState } from './remove-worktree-store-cleanup'
import { purgeOrphanedRuntimeSshProjects } from './orphaned-runtime-ssh-project-purge'
import { deleteWorkspaceChatDrafts } from './removed-worktree-chat-drafts'
import {
  flushPurgedWorkspaceEdits,
  type ConfirmedUnsavedDiscards
} from './removed-workspace-unsaved-files'
import { forgetDesktopCreatedServerTabsOf } from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import { withoutShownSurfaceIds } from './removed-worktree-surface-ids'
import type { WorktreeStateBeforeRemoval } from './worktree-state-before-removal'
import type { AppStoreGet, AppStoreSet } from '../../../types'

/** After backend success: unregister browsers before other teardown, then dispose SSH relay only after terminals so mounted panes cannot hit a missing relay. */
export async function tearDownRemovedWorktreeRendererState(args: {
  set: AppStoreSet
  get: AppStoreGet
  worktreeId: string
  hostId: ExecutionHostId | undefined
  requiredExecutionHostId: ExecutionHostId | null
  beforeRemoval: WorktreeStateBeforeRemoval
  hasTwin: () => boolean
  preserveTwin: () => boolean
  checkoutReplaced: () => boolean
  canFinish: () => boolean
  paired?: PairedWorkspaceVmCleanup
  /** The catalog the host's removal produced, when the host stamps it. */
  catalogVersion?: WorktreeCatalogVersion
  confirmedDiscards?: ConfirmedUnsavedDiscards
}): Promise<void> {
  const { set, get, worktreeId, hostId, requiredExecutionHostId, beforeRemoval } = args
  const cleanupVm = (scope = requiredExecutionHostId) =>
    cleanupEphemeralVmRuntimesForDeleted({
      deletedWorkspace: { workspaceId: worktreeId, desktopWorktrees: get().allWorktrees },
      paired: args.paired,
      ...(scope
        ? { hostScopedWorkspaces: [{ workspaceId: worktreeId, executionHostId: scope }] }
        : { workspaceIds: [worktreeId] })
    })
  const current = () => args.paired?.pairingRevision() !== null && !args.checkoutReplaced()
  const canClearWorkspace = () => current() && !args.preserveTwin()
  const finishDetached = async () => {
    if (!args.checkoutReplaced()) {
      await purgeOrphanedRuntimeSshProjects(
        get,
        (await cleanupVm(requiredExecutionHostId ?? hostId)).destroyedSshTargetIds
      )
    }
  }
  if (!current()) {
    return finishDetached()
  }
  // Record removal version before await so earlier listings cannot restore its row.
  if (hostId && args.catalogVersion) {
    const catalogVersion = args.catalogVersion
    set((s) =>
      appliedWorktreeCatalogVersionPatch(
        s,
        getRepoIdFromWorktreeId(worktreeId),
        hostId,
        catalogVersion
      )
    )
  }
  // A twin can reappear during a label save or another teardown await. Stop before touching shared IDs.
  if (!canClearWorkspace()) {
    return finishDetached()
  }
  // Why the captured keys: closing a structured chat keeps its conversation's draft, and a listing
  // refresh may already have dropped these tabs.
  deleteWorkspaceChatDrafts(beforeRemoval.chatDraftKeys)
  forgetDesktopCreatedServerTabsOf(worktreeId)
  for (const tab of get().unifiedTabsByWorktree[worktreeId] ?? []) {
    if (tab.contentType === 'agent-session') {
      get().closeUnifiedTab(tab.id, {
        preserveWorktreeSelection: true,
        recordInteraction: false
      })
    }
  }
  // Only successful backend removal retires surfaces; browsers unregister first. Selection follows row removal when successor is chosen.
  await Promise.resolve(
    get().shutdownWorktreeBrowsers(worktreeId, { preserveWorktreeSelection: true })
  )
  if (!canClearWorkspace()) {
    return finishDetached()
  }
  // Retire the desktop profile before a stalled PTY can hand its owner ID to a new checkout.
  void get().deleteManagedBrowserSessionProfile({ kind: 'worktree', id: worktreeId })
  await get().shutdownWorktreeTerminals(worktreeId, {
    shutdownReason: 'remove-worktree',
    // The backend removal above already killed the workspace's PTYs.
    backendOwnsPtyTeardown: true,
    preserveWorkspace: () => {
      if (args.paired?.pairingRevision() === null || args.checkoutReplaced()) {
        return 'replaced'
      }
      // A rejected stop must leave the original row available for a cleanup retry.
      return args.hasTwin() ? 'shared' : undefined
    }
  })
  if (current()) {
    if (args.preserveTwin()) {
      const state = get()
      const retained = new Set(
        (state.tabsByWorktree[worktreeId] ?? []).flatMap((tab) =>
          collectPtyIdsForTab(state, tab.id, tab.ptyId)
        )
      )
      retireRemovedWorktreeTerminalNotices(
        beforeRemoval.terminalNotices.filter((notice) => !retained.has(notice.ptyId))
      )
    } else {
      retireRemovedWorktreeTerminalNotices(beforeRemoval.terminalNotices)
      disposeRemovedWorktreeParkedTerminalWatchers(worktreeId, beforeRemoval.terminalPtyIds)
    }
  }
  // Why: dispose the SSH relay AFTER terminal teardown so a still-mounted pane can't hit a gone relay and toast "SSH not active".
  if (args.checkoutReplaced()) {
    return
  }
  // Destroying our own VM can remove its pairing, but a new registration still owns its rows.
  const retiring = canClearWorkspace()
  const runtimeCleanup = await cleanupVm(
    retiring ? requiredExecutionHostId : (requiredExecutionHostId ?? hostId)
  )
  const canFinish = () =>
    retiring && args.canFinish() && !args.checkoutReplaced() && !args.preserveTwin()
  if (!canFinish()) {
    return purgeOrphanedRuntimeSshProjects(get, runtimeCleanup.destroyedSshTargetIds)
  }
  const tabs = get().tabsByWorktree[worktreeId] ?? []
  // Main's frame can drop the lists before this runs, so records of tabs it dropped go by captured id.
  const dropped = withoutShownSurfaceIds(get(), beforeRemoval.surfaceIds)
  const tabIds = new Set([...tabs.map((t) => t.id), ...dropped.tabIds])

  // Why: this path deletes tabsByWorktree wholesale (not via closeTab), so purge the module-level tab maps here too.
  detachedHeadAutoDerivedDisplayNames.delete(worktreeId)
  forgetForegroundTerminalTabs(tabIds)
  forgetAgentStartupDeliveriesForTabs(tabIds)
  forgetNativeChatCliForkOriginsForWorktree(worktreeId)

  // Why: snapshot the sidebar top-row anchor in the same tick we remove the row; recording at click time goes stale across the await.
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')

  // Why: delayed views must commit text the teardown may offer back.
  flushPurgedWorkspaceEdits(get(), [{ id: worktreeId }])
  applyRemoveWorktreeSuccessState(
    set,
    worktreeId,
    tabIds,
    requiredExecutionHostId ?? hostId,
    args.confirmedDiscards,
    dropped
  )
  // Purge destroyed-target projects after row removal so selection clears with the row, not earlier.
  await purgeOrphanedRuntimeSshProjects(get, runtimeCleanup.destroyedSshTargetIds)
  if (!canFinish()) {
    return
  }
  get().removeWorkspaceSpaceWorktrees?.(
    hostId ? [{ id: worktreeId, executionHostId: hostId }] : [worktreeId]
  )
  // Why: PR/commit-message generation records are keyed by worktree; prune to the surviving set so they don't leak.
  const liveWorktreeKeys = new Set(
    get()
      .allWorktrees()
      .map((w) => w.id)
  )
  // Optional-chained: minimal store assemblies (some unit tests) omit the generation slices.
  get().prunePullRequestGenerationRecords?.(liveWorktreeKeys)
  get().pruneCommitMessageGenerationRecords?.(liveWorktreeKeys)
}
