import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { WorkspaceSpaceChange } from '../../../../../../shared/workspace-disk-space/workspace-space-change'
import { useAppStore } from '@/store/index'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  currentWindowKey,
  isCurrentTabWindowWorkspace,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { openUncommittedEntry } from '../../../right-sidebar/source-control/listing/open-uncommitted-entry'
import { readGitCommandFailureMessage } from '../../../right-sidebar/source-control/commit/git-command-failure-message'
import { translate } from '@/i18n/i18n'

export function openWorkspaceSpaceChange(
  worktree: WorkspaceSpaceWorktree,
  entry: GitStatusEntry
): void {
  const change = { path: entry.path, area: entry.area }
  void revealWorkspaceSpaceChange(worktree.worktreeId, worktree.executionHostId, change, 'click')
}

export async function revealWorkspaceSpaceChange(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  change: WorkspaceSpaceChange,
  source: 'click' | 'owner' = 'owner',
  isCurrent: () => boolean = () => true
): Promise<void> {
  const unavailable = (): never => {
    throw new Error(
      translate('workspaceSpace.changes.unavailable', 'The workspace owner is no longer available.')
    )
  }
  try {
    const state = useAppStore.getState()
    const worktree = getWorktreeOnHostFromState(state, worktreeId, executionHostId)
    if (!worktree && !executionHostId) {
      return unavailable()
    }
    const ownerHostId = executionHostId ?? worktree?.hostId ?? LOCAL_EXECUTION_HOST_ID
    const ownedElsewhere = () =>
      ownerWindowKeyOfWorkspace(worktreeId, ownerHostId) !== currentWindowKey() &&
      !isCurrentTabWindowWorkspace(worktreeId, ownerHostId)
    if (
      source === 'click' &&
      (window.location.pathname.endsWith('/space.html') || ownedElsewhere())
    ) {
      const reveal = window.api.workspaceSpace.revealWorktree
      if (!reveal) {
        return unavailable()
      }
      await reveal(worktreeId, ownerHostId, change).catch(unavailable)
      return
    }
    const repo =
      worktree &&
      state.repos.find((repo) => repoMatchesHostIdentity(repo, worktree.repoId, ownerHostId))
    const target = ipcOrRuntimeTargetForHostId(ownerHostId)
    if (!worktree || !repo || !target) {
      return unavailable()
    }
    const status = await getRuntimeGitStatus(
      {
        target,
        worktreeId,
        worktreePath: worktree.path,
        connectionId: repo.connectionId ?? undefined
      },
      { includeLineStats: false }
    )
    if (!isCurrent()) {
      return
    }
    const entry = status.entries.find(
      (entry) => entry.path === change.path && entry.area === change.area
    )
    if (!entry) {
      throw new Error(
        translate(
          'workspaceSpace.changes.stale',
          'This file is no longer in the uncommitted changes. Refresh Space to update the list.'
        )
      )
    }
    if (ownedElsewhere()) {
      return unavailable()
    }
    const activated = activateAndRevealWorktree(worktreeId, {
      navigationIntent: 'user-open',
      providesInitialSurface: true,
      executionHostId: ownerHostId
    })
    if (activated === false) {
      return
    }
    openUncommittedEntry(useAppStore.getState(), worktreeId, worktree.path, entry, {
      preview: true,
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
    })
  } catch (error) {
    if (!isCurrent()) {
      return
    }
    toast.error(translate('workspaceSpace.changes.openFailed', 'Could not open changes'), {
      description: readGitCommandFailureMessage(error) ?? String(error)
    })
  }
}
