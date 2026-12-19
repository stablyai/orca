import { useAppStore } from '@/store/index'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { hasRecordIndependentRenderableTab } from '@/store/slices/tabs/tabs-reconciliation'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { worktreeLaunchWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import {
  emptyWorkspaceDefaultChatAwaitsDetection,
  loadEmptyWorkspaceDefaultChatDetection,
  openDefaultAgentChatInEmptyWorkspace
} from '@/lib/workspace/activation/initial-surface/empty-workspace-default-agent-chat'
import {
  holdEmptyWorkspaceDefaultSurfaceForLaunch,
  isEmptyWorkspaceDefaultSurfacePending
} from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import {
  hasRecentWorkspaceSwitchWake,
  takeRecentWorkspaceSwitchWake
} from '@/lib/workspace/activation/workspace-switch-user-act'

// Both server seeders share one key so a single user open feeds only one of them.
const USER_OPEN_CONSUMER = 'empty-server-workspace-default-surface'

export function userOpenAwaitsServerWorkspaceSurface(worktreeId: string): boolean {
  return hasRecentWorkspaceSwitchWake(worktreeId, USER_OPEN_CONSUMER)
}

/** Opens the default chat for a user-opened empty server workspace, else its shell; true when a surface was requested. */
export async function seedEmptyServerWorkspaceSurface(
  worktreeId: string,
  opts: {
    userOpened: boolean
    /** Re-run after the detection wait: another seeder may have filled the workspace. */
    stillEmpty: () => boolean
    seedShell: () => Promise<boolean>
  }
): Promise<boolean> {
  if (opts.userOpened) {
    const release = holdEmptyWorkspaceDefaultSurfaceForLaunch(worktreeId)
    try {
      // Why: a cold paired host has no cached default agent yet, so load its preferences first.
      await ensureAgentLaunchPreferences(
        useAppStore.getState(),
        worktreeLaunchWorkspace(worktreeId)
      ).catch(() => undefined)
      if (emptyWorkspaceDefaultChatAwaitsDetection(worktreeId)) {
        await loadEmptyWorkspaceDefaultChatDetection(worktreeId)
      }
    } finally {
      release()
    }
    if (!opts.stillEmpty()) {
      return false
    }
  }
  if (
    opts.userOpened &&
    openDefaultAgentChatInEmptyWorkspace(worktreeId, () => {
      void opts.seedShell().catch((error) => {
        console.warn('[web-session-tabs-sync] default surface shell fallback failed:', error)
      })
      return true
    })
  ) {
    return true
  }
  return opts.seedShell()
}

/** True while nothing, local or pending, holds the workspace's first surface. */
export function serverWorkspaceAwaitsFirstSurface(worktreeId: string): boolean {
  const state = useAppStore.getState()
  return !(
    state.tabsByWorktree[worktreeId]?.length ||
    isEmptyWorkspaceDefaultSurfacePending(worktreeId) ||
    hasSplitLandingGroup(state, worktreeId) ||
    hasRecordIndependentRenderableTab(state, worktreeId) ||
    findPendingWorktreeCreationId(state.pendingWorktreeCreations, worktreeId) !== null ||
    hasStructuredAgentLaunchInWorktree(worktreeId) ||
    // A shell here locks the folder and fails the Windows delete retry.
    awaitsWorktreeDeleteRetry(worktreeId) ||
    // A local surface can precede its publication in the host's empty snapshot.
    state.reconcileWorktreeTabModel(worktreeId).renderableTabCount !== 0
  )
}

export function takeServerWorkspaceUserOpen(worktreeId: string): boolean {
  return takeRecentWorkspaceSwitchWake(worktreeId, USER_OPEN_CONSUMER)
}
