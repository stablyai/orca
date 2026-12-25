import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { transitionLaunchDrafts } from '@/components/native-chat/drafts/native-chat-launch-draft-transition'
import {
  buildLocalFolderUpgradeRenameState,
  hasRemoteFolderTwin
} from '@/store/slices/worktrees/session/local-folder-upgrade-migration'
import { withRenamedPreviewOwners } from '@/store/slices/editor/file-ids/markdown-preview-owner-rename'
import { useAppStore } from '@/store'

export type MultiRepoProjectUpgradeResult = {
  upgraded: boolean
  projectId?: string
  repoId?: string
  migratedWorktreeIds?: readonly (readonly [string, string])[]
  sessionRekeyFailed?: boolean
}

/** Migrates open workspace tabs, drafts, and active selection before refreshing catalog lists. */
export async function applyMultiRepoProjectUpgradeResult(
  result: MultiRepoProjectUpgradeResult
): Promise<void> {
  if (!result.upgraded) {
    return
  }
  const appState = useAppStore.getState()
  for (const [oldWorktreeId, newWorktreeId] of result.migratedWorktreeIds ?? []) {
    if (oldWorktreeId === newWorktreeId) {
      continue
    }
    transitionLaunchDrafts((source) =>
      source.executionHostId === LOCAL_EXECUTION_HOST_ID && source.workspaceId === oldWorktreeId
        ? { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId: newWorktreeId }
        : undefined
    )
    const latestState = useAppStore.getState()
    if (hasRemoteFolderTwin(latestState, oldWorktreeId)) {
      useAppStore.setState((s) => {
        const patch = withRenamedPreviewOwners(
          s,
          buildLocalFolderUpgradeRenameState(s, oldWorktreeId, newWorktreeId),
          oldWorktreeId,
          newWorktreeId
        )
        return Object.keys(patch).length > 0 ? patch : s
      })
    } else {
      appState.migrateWorktreeIdentity(oldWorktreeId, newWorktreeId)
    }
  }
  await Promise.all([
    appState.fetchReposForAllHosts(),
    appState.fetchProjectGroupsForAllHosts(),
    appState.fetchFolderWorkspacesForAllHosts()
  ])
  if (result.repoId) {
    await useAppStore.getState().fetchWorktrees(result.repoId, {
      forceLocalOwner: true,
      forceFresh: true
    })
  }
}
