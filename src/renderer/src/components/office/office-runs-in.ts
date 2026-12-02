import type { AppState } from '@/store/types'

/** What the Runs in choices read: projects, their workspaces, and each workspace's task groups. */
export type OfficeCatalog = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'agentTaskGroupsByWorkspace'
>
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectWorkspaceAgentTaskGroups } from '@/store/slices/ui/agent-task-group-source'
import { translate } from '@/i18n/i18n'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OfficeRunsIn } from '../../../../shared/offices/office-record'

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

type OfficeWorktree = OfficeCatalog['worktreesByRepo'][string][number]

/**
 * The workspace an office refers to. Its saved host picks the row; an office saved before hosts
 * were kept resolves only when one host lists that id, so it never runs on a different host's copy.
 */
export function findOfficeWorktree(
  state: OfficeCatalog,
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): OfficeWorktree | null {
  const byRepo = selectWorktreesByRepo(state) ?? {}
  if (executionHostId) {
    return findIndexedWorktreeOwnerForHost(byRepo, worktreeId, executionHostId)
  }
  const matches = Object.values(byRepo)
    .flat()
    .filter((candidate) => candidate.id === worktreeId)
  return matches.length === 1 ? matches[0] : null
}

/** A workspace's host, read from its own project's row rather than the first row with its id. */
export function projectWorktreeHost(
  state: OfficeCatalog,
  repoId: string,
  worktreeId: string
): ExecutionHostId | undefined {
  return ((selectWorktreesByRepo(state) ?? {})[repoId] ?? []).find(
    (candidate) => candidate.id === worktreeId
  )?.hostId
}

export function officeTaskGroupChoices(
  state: OfficeCatalog,
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): { id: string; name: string }[] {
  const worktree = findOfficeWorktree(state, worktreeId, executionHostId)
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
  runsIn: OfficeRunsIn | null
): { project: string; workspace: string; taskGroup: string | null } | null {
  const worktree = runsIn
    ? findOfficeWorktree(state, runsIn.worktreeId, runsIn.executionHostId)
    : null
  const repo = worktree && state.repos.find((candidate) => candidate.id === worktree.repoId)
  const workspace =
    runsIn && repo
      ? officeWorkspaceChoices(state, repo.id).find(
          (choice) => choice.worktreeId === runsIn.worktreeId
        )
      : undefined
  if (!runsIn || !repo || !workspace) {
    return null
  }
  const group = officeTaskGroupChoices(state, runsIn.worktreeId, runsIn.executionHostId).find(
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
