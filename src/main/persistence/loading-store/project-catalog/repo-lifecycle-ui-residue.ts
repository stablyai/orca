import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'

export function pruneDeregisteredRepoUiResidue(
  ui: PersistedState['ui'],
  orphanRepoIds: ReadonlySet<string>
): void {
  const isOrphanWorktree = (worktreeId: string): boolean =>
    orphanRepoIds.has(getRepoIdFromWorktreeId(worktreeId))
  if (ui.lastActiveRepoId && orphanRepoIds.has(ui.lastActiveRepoId)) {
    ui.lastActiveRepoId = null
  }
  if (ui.lastActiveWorktreeId && isOrphanWorktree(ui.lastActiveWorktreeId)) {
    ui.lastActiveWorktreeId = null
  }
  ui.filterRepoIds = ui.filterRepoIds?.filter((repoId) => !orphanRepoIds.has(repoId)) ?? []
  for (const record of [
    ui.explorerDisplayRootByWorktree,
    ui.showDotfilesByWorktree,
    ui.gitGraphFiltersByWorktree,
    ui.notificationsMutedByWorktree,
    ui.rightSidebarStateByWorktree
  ]) {
    for (const worktreeId of Object.keys(record ?? {})) {
      if (isOrphanWorktree(worktreeId)) {
        delete record?.[worktreeId]
      }
    }
  }
}
