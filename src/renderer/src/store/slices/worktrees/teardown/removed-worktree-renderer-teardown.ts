import { retireRemovedWorktreeTerminalNotices } from '../../../terminals/retirement/terminal-notice-removal'
import {
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { WorktreeCatalogVersion } from '../../../../../../shared/worktree/catalog/catalog-version'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'
import { cleanupEphemeralVmRuntimesForDeleted } from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { forgetAgentStartupDeliveriesForTabs } from '@/lib/agent-session/launch/startup/agent-startup-delivery-guards'
import { forgetForegroundTerminalTabs } from '@/components/terminal-pane/parking/retention/foreground-terminal-tabs'
import { forgetNativeChatCliForkOriginsForWorktree } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'
import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { disposeRemovedWorktreeParkedTerminalWatchers } from '../../../../components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { detachedHeadAutoDerivedDisplayNames } from '../metadata/detached-head-display-name'
import { applyRemoveWorktreeSuccessState } from './remove-worktree-store-cleanup'
import {
  purgeOrphanedRuntimeSshProjects,
  isRuntimeSshTargetReused
} from './orphaned-runtime-ssh-project-purge'
import { deleteWorkspaceChatDrafts } from './removed-worktree-chat-drafts'
import {
  flushPurgedWorkspaceEdits,
  type ConfirmedUnsavedDiscards
} from './removed-workspace-unsaved-files'
import { forgetDesktopCreatedServerTabsOf } from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import type { RemovalOwner } from './host-qualified-worktree-row-removal'
import type { WorktreeStateBeforeRemoval } from './worktree-state-before-removal'

type RendererTeardown = {
  set: WorktreeSliceSet
  get: WorktreeSliceGet
  worktreeId: string
  hostId: ExecutionHostId
  removedOwner: RemovalOwner
  projectCatalog: Pick<ReturnType<WorktreeSliceGet>, 'repos' | 'projectHostSetups'>
  sharesHost: (host?: ExecutionHostId) => boolean
  preserveSurvivor: () => boolean
  beforeRemoval: WorktreeStateBeforeRemoval
  /** The catalog the host's removal produced, when the host stamps it. */
  catalogVersion?: WorktreeCatalogVersion
  confirmedDiscards?: ConfirmedUnsavedDiscards
}

export async function tearDownRemovedWorktreeRendererState(args: RendererTeardown): Promise<void> {
  const { set, get, worktreeId, hostId, preserveSurvivor, sharesHost } = args
  // Fence pre-removal listings only while the host still names the removed copy.
  if (args.catalogVersion && !sharesHost()) {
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
  if (!preserveSurvivor()) {
    await shutdownRemovedWorktreeSurfaces(args)
  }

  // Dispose the relay after terminal shutdown, even if a different host now owns the ID.
  const canCleanup = (sshTargetId?: string) =>
    !sharesHost() &&
    (!sshTargetId ||
      (!sharesHost(toSshExecutionHostId(sshTargetId)) &&
        !isRuntimeSshTargetReused(get(), args.projectCatalog, worktreeId, sshTargetId)))
  const runtimeCleanup = !sharesHost()
    ? await cleanupEphemeralVmRuntimesForDeleted({
        hostScopedWorkspaces: [{ workspaceId: worktreeId, executionHostId: hostId }],
        canCleanup
      })
    : undefined
  if (!preserveSurvivor()) {
    clearRemovedWorktreeState(args)
  }
  if (runtimeCleanup) {
    await purgeOrphanedRuntimeSshProjects(
      get,
      args.projectCatalog,
      runtimeCleanup.destroyedSshTargetIds,
      canCleanup
    )
  }
}

async function shutdownRemovedWorktreeSurfaces(args: RendererTeardown): Promise<void> {
  const { get, worktreeId, beforeRemoval, preserveSurvivor } = args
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
  if (preserveSurvivor()) {
    return
  }
  // Why here too: an SSH or paired workspace's pages use this desktop's profile, which that host's removal never reaches.
  void get().deleteManagedBrowserSessionProfile({ kind: 'worktree', id: worktreeId })
  await get().shutdownWorktreeTerminals(worktreeId, {
    shutdownReason: 'remove-worktree',
    // The backend removal above already killed the workspace's PTYs.
    backendOwnsPtyTeardown: true,
    canCommitWorkspace: () => !preserveSurvivor()
  })
  preserveSurvivor()
}

function clearRemovedWorktreeState(args: RendererTeardown): void {
  const { set, get, worktreeId, hostId, beforeRemoval } = args
  const tabs = get().tabsByWorktree[worktreeId] ?? []
  const tabIds = new Set(tabs.map((t) => t.id))

  // Why: this path deletes tabsByWorktree wholesale (not via closeTab), so purge the module-level tab maps here too.
  detachedHeadAutoDerivedDisplayNames.delete(worktreeId)
  forgetForegroundTerminalTabs(tabIds)
  forgetAgentStartupDeliveriesForTabs(tabIds)
  forgetNativeChatCliForkOriginsForWorktree(worktreeId)

  // Why: snapshot the sidebar top-row anchor in the same tick we remove the row; recording at click time goes stale across the await.
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')

  // Why: dispose parked terminal watchers only on explicit deletion; identity migration/remounts must keep buffered PTY state.
  disposeRemovedWorktreeParkedTerminalWatchers(worktreeId, beforeRemoval.terminalPtyIds)
  // Why: delayed views must commit text the teardown may offer back.
  flushPurgedWorkspaceEdits(get(), [{ id: worktreeId }])
  if (args.preserveSurvivor()) {
    return
  }
  applyRemoveWorktreeSuccessState(
    set,
    worktreeId,
    tabIds,
    hostId,
    args.confirmedDiscards,
    args.removedOwner
  )
  retireRemovedWorktreeTerminalNotices(beforeRemoval.terminalNotices)
  get().removeWorkspaceSpaceWorktrees?.([{ id: worktreeId, executionHostId: hostId }])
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
