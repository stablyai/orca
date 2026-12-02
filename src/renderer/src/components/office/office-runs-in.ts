import type { AppState } from '@/store/types'

/** What the Runs in choices read: projects, their workspaces, and each workspace's task groups. */
export type OfficeCatalog = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'agentTaskGroupsByWorkspace'
>
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectWorkspaceAgentTaskGroups } from '@/store/slices/ui/agent-task-group-source'
import { translate } from '@/i18n/i18n'

export type OfficeWorkspaceChoice = {
  worktreeId: string
  repoId: string
  /** What the workspace list calls it: its branch, then main checkout or worktree. */
  label: string
}

function branchName(branch: string | null | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '')
}

/** Projects with at least one workspace, in the sidebar's repo order. */
export function officeProjectChoices(state: OfficeCatalog): { repoId: string; name: string }[] {
  const byRepo = selectWorktreesByRepo(state) ?? {}
  return state.repos
    .filter((repo) => (byRepo[repo.id]?.length ?? 0) > 0)
    .map((repo) => ({ repoId: repo.id, name: repo.displayName }))
}

export function officeWorkspaceChoices(
  state: OfficeCatalog,
  repoId: string
): OfficeWorkspaceChoice[] {
  const worktrees = (selectWorktreesByRepo(state) ?? {})[repoId] ?? []
  return worktrees.map((worktree) => {
    const branch = branchName(worktree.branch) || worktree.displayName
    const kind = worktree.isMainWorktree
      ? translate('components.native-chat.composerWorkspace.mainCheckout', 'Main checkout')
      : translate('components.native-chat.composerWorkspace.worktree', 'Worktree')
    return { worktreeId: worktree.id, repoId, label: `${branch} · ${kind}` }
  })
}

export function officeTaskGroupChoices(
  state: OfficeCatalog,
  worktreeId: string
): { id: string; name: string }[] {
  const worktree = Object.values(selectWorktreesByRepo(state) ?? {})
    .flat()
    .find((candidate) => candidate.id === worktreeId)
  if (!worktree) {
    return []
  }
  return (selectWorkspaceAgentTaskGroups(state, worktree.id, worktree.hostId)?.groups ?? []).map(
    (group) => ({ id: group.id, name: group.name })
  )
}

/**
 * Project, workspace and task group names for an office's Runs in, as they are now. A task group
 * that was deleted since is named as such, not as no group, since the office still refers to it.
 */
export function describeOfficeRunsIn(
  state: OfficeCatalog,
  runsIn: { worktreeId: string; taskGroupId?: string } | null
): { project: string; workspace: string; taskGroup: string | null } | null {
  if (!runsIn) {
    return null
  }
  for (const repo of state.repos) {
    const workspace = officeWorkspaceChoices(state, repo.id).find(
      (choice) => choice.worktreeId === runsIn.worktreeId
    )
    if (workspace) {
      const group = officeTaskGroupChoices(state, runsIn.worktreeId).find(
        (candidate) => candidate.id === runsIn.taskGroupId
      )
      return {
        project: repo.displayName,
        workspace: workspace.label,
        taskGroup:
          group?.name ??
          (runsIn.taskGroupId
            ? translate('office.runsIn.deletedTaskGroup', 'Deleted task group')
            : null)
      }
    }
  }
  return null
}
