import { collectPtyIdsForTab } from '../../../terminals/retirement/terminal-tab-retirement'
import { retireRemovedWorktreeTerminalNotices } from '../../../terminals/retirement/terminal-notice-removal'
import { TERMINAL_STOP_TIMEOUT_MS } from '../../../terminals/sleep/terminal-shutdown'
import { isManagedBrowserProfileOf } from '../../../../../../shared/browser/profiles/browser-profile-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { WorktreeCatalogVersion } from '../../../../../../shared/worktree/catalog/catalog-version'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'
import {
  cleanupEphemeralVmRuntimesForDeleted,
  type PairedWorkspaceVmCleanup
} from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { forgetAgentStartupDeliveriesForTabs } from '@/lib/agent-session/launch/startup/agent-startup-delivery-guards'
import { forgetForegroundTerminalTabs } from '@/components/terminal-pane/parking/retention/foreground-terminal-tabs'
import { forgetNativeChatCliForkOriginsForWorktree } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'
import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { disposeRemovedWorktreeParkedTerminalWatchers } from '../../../../components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { detachedHeadAutoDerivedDisplayNames } from '../metadata/detached-head-display-name'
import { resolveSameIdSurvivingHostId } from './host-qualified-worktree-row-removal'
import { applyRemoveWorktreeSuccessState } from './remove-worktree-store-cleanup'
import { purgeOrphanedRuntimeSshProjects } from './orphaned-runtime-ssh-project-purge'
import { deleteWorkspaceChatDrafts } from './removed-worktree-chat-drafts'
import {
  flushPurgedWorkspaceEdits,
  type ConfirmedUnsavedDiscards
} from './removed-workspace-unsaved-files'
import { forgetDesktopCreatedServerTabsOf } from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import type { WorktreeStateBeforeRemoval } from './worktree-state-before-removal'

/** After backend success: unregister browsers before other teardown, then dispose SSH relay only after terminals so mounted panes cannot hit a missing relay. */
export async function tearDownRemovedWorktreeRendererState(args: {
  set: WorktreeSliceSet
  get: WorktreeSliceGet
  worktreeId: string
  hostId: ExecutionHostId | undefined
  requiredExecutionHostId: ExecutionHostId | null
  beforeRemoval: WorktreeStateBeforeRemoval
  preserveTwin: () => boolean
  ignoreScan: boolean
  paired?: PairedWorkspaceVmCleanup
  /** The catalog the host's removal produced, when the host stamps it. */
  catalogVersion?: WorktreeCatalogVersion
  confirmedDiscards?: ConfirmedUnsavedDiscards
}): Promise<void> {
  const { set, get, worktreeId, hostId, requiredExecutionHostId, beforeRemoval } = args
  const cleanupVm = () =>
    cleanupEphemeralVmRuntimesForDeleted(
      requiredExecutionHostId
        ? {
            paired: args.paired,
            hostScopedWorkspaces: [
              { workspaceId: worktreeId, executionHostId: requiredExecutionHostId }
            ]
          }
        : { workspaceIds: [worktreeId] }
    )
  const current = () => args.paired?.pairingRevision() !== null
  const canClearWorkspace = () => current() && !args.preserveTwin()
  const finishDetached = async () =>
    purgeOrphanedRuntimeSshProjects(get, (await cleanupVm()).destroyedSshTargetIds)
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
  // SSH and paired hosts cannot delete the desktop profile left behind by their checkout.
  const owner = { kind: 'worktree', id: worktreeId } as const
  let retiringProfileId: string | undefined
  const deleteBrowserProfile = () => {
    const state = get()
    const profiles = state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]
    const profile = profiles?.find((entry) => isManagedBrowserProfileOf(entry, owner))
    // A returning twin can create a different profile before the stop settles.
    if (profile && profile.id === retiringProfileId) {
      return
    }
    retiringProfileId = profile?.id
    void state.deleteManagedBrowserSessionProfile(owner)
  }
  const deleteIfUnowned = () => {
    if (
      current() &&
      !resolveSameIdSurvivingHostId(get(), worktreeId, requiredExecutionHostId, args.ignoreScan)
    ) {
      deleteBrowserProfile()
    }
  }
  // Give returning owners the terminal stop budget, but don't strand the profile on a hung PTY.
  const profileTimer = setTimeout(deleteIfUnowned, TERMINAL_STOP_TIMEOUT_MS)
  try {
    await get().shutdownWorktreeTerminals(worktreeId, {
      shutdownReason: 'remove-worktree',
      // The backend removal above already killed the workspace's PTYs.
      backendOwnsPtyTeardown: true,
      preserveWorkspace: () => {
        if (!current()) {
          return 'replaced'
        }
        return args.preserveTwin() ? 'shared' : undefined
      }
    })
  } catch (error) {
    deleteIfUnowned()
    throw error
  } finally {
    clearTimeout(profileTimer)
  }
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
  const runtimeCleanup = await cleanupVm()
  if (!canClearWorkspace()) {
    return purgeOrphanedRuntimeSshProjects(get, runtimeCleanup.destroyedSshTargetIds)
  }
  deleteBrowserProfile()
  const tabs = get().tabsByWorktree[worktreeId] ?? []
  const tabIds = new Set(tabs.map((t) => t.id))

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
    args.confirmedDiscards
  )
  // Purge destroyed-target projects after row removal so selection clears with the row, not earlier.
  await purgeOrphanedRuntimeSshProjects(get, runtimeCleanup.destroyedSshTargetIds)
  if (!current()) {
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
