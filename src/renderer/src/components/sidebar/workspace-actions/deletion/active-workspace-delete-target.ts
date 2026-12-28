import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isContextWorktreeDeletable } from '@/components/sidebar/workspace-actions/context-menu/worktree-context-menu-policy'
import {
  createWorktreeContextMenuDeleteIntent,
  runWorktreeContextMenuDeleteIntent,
  type WorktreeContextMenuDeleteIntent
} from '@/components/sidebar/workspace-actions/context-menu/worktree-context-menu-delete-intent'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { useAppStore } from '@/store/index'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import type { AppState } from '@/store/types'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { isHome, type BotHomeOwner } from '#shared/bots/workspaces/bot-homes'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export function resolveActiveWorkspaceDeleteIntent(
  state: AppState,
  botOwners: readonly BotHomeOwner[] = []
): WorktreeContextMenuDeleteIntent | null {
  const activeKey = state.activeWorkspaceKey ?? state.activeWorktreeId
  if (!activeKey) {
    return null
  }
  const activeHostId = state.activeWorkspaceExecutionHostId ?? undefined
  const scope = parseWorkspaceKey(activeKey)
  if (scope?.type === 'folder') {
    const resolved = resolveQualifiedIndexedFolderWorkspace(
      state,
      scope.folderWorkspaceId,
      activeHostId
    )
    if (resolved.kind !== 'selected') {
      return null
    }
    const { workspace: folder, hostId } = resolved.value
    if (isHome({ ...folder, executionHostId: hostId }, botOwners)) {
      return null
    }
    return {
      kind: 'folder',
      folderWorkspaceId: folder.id,
      executionHostId: hostId
    }
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : activeKey
  const target = getWorktreeOnHostFromState(state, worktreeId, activeHostId)
  if (!target) {
    return null
  }
  if (getDeleteStateForWorktreeHost(target, state.deleteStateByWorktreeId)?.isDeleting) {
    return null
  }
  const matchingRepos = getIndexedReposById(state.repos, target.repoId)
  const targetHostId = target.hostId
  const repo = targetHostId
    ? matchingRepos.find((entry) => repoMatchesHostIdentity(entry, target.repoId, targetHostId))
    : matchingRepos.length === 1
      ? matchingRepos[0]
      : undefined
  if (!isContextWorktreeDeletable(target, repo)) {
    return null
  }
  return createWorktreeContextMenuDeleteIntent({
    worktree: target,
    batchDeleteWorktrees: [target],
    isMultiContext: false
  })
}

function isActiveMainWorktree(state: AppState): boolean {
  const activeKey = state.activeWorkspaceKey ?? state.activeWorktreeId
  const scope = activeKey ? parseWorkspaceKey(activeKey) : null
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : scope ? null : activeKey
  const hostId = state.activeWorkspaceExecutionHostId ?? undefined
  return Boolean(
    worktreeId && getWorktreeOnHostFromState(state, worktreeId, hostId)?.isMainWorktree
  )
}

function explainMainWorktreeKept(): void {
  toast.info(
    translate(
      'auto.components.status.bar.ResourceUsageStatusSegment.946724a70a',
      'The main workspace cannot be deleted.'
    )
  )
}

export function createActiveWorkspaceDeleteHandler(args: {
  workspaceChromeActive: boolean
  floatingWorkspaceFocused: boolean
  activeWorktreeId: string | null
  claim: (run: () => void) => boolean
}): () => boolean {
  return () => {
    const store = useAppStore.getState()
    if (
      !args.workspaceChromeActive ||
      args.floatingWorkspaceFocused ||
      (!args.activeWorktreeId && !store.activeWorkspaceKey) ||
      store.activeModal !== 'none' ||
      // In-page notices (phone in use, Codex restart) sit beside the work; they don't cover it.
      hasVisibleOverlay({ ignoreMatches: '[data-overlay-focus-scope="parent"]' })
    ) {
      return false
    }
    const intent = resolveActiveWorkspaceDeleteIntent(store, [...readBots(), ...readBotGroups()])
    if (!intent) {
      return isActiveMainWorktree(store) && args.claim(explainMainWorktreeKept)
    }
    return args.claim(() => runWorktreeContextMenuDeleteIntent(intent))
  }
}
