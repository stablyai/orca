import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import { agentTaskGroupWorkspaceKey } from '@/components/sidebar/workspace-card/task-groups/agent-task-group-workspace-key'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OfficeRunsIn } from '../../../../shared/offices/office-record'
import {
  findOfficeWorktree,
  officeRowHost,
  officeTaskGroupChoices,
  projectWorktreeHost
} from './office-runs-in'

/** Each level is an existing item or a new one named here, created when the office is saved. */
export type RunsInDraft = {
  /** `unchanged`: the project stays in whatever group it is in. */
  projectGroup:
    | { kind: 'unchanged' }
    | { kind: 'existing'; id: string }
    | { kind: 'new'; name: string }
  repoId: string
  workspace: { kind: 'existing'; id: string } | { kind: 'new'; name: string }
  taskGroup: { kind: 'none' } | { kind: 'existing'; id: string } | { kind: 'new'; name: string }
}

export function emptyRunsInDraft(): RunsInDraft {
  return {
    projectGroup: { kind: 'unchanged' },
    repoId: '',
    workspace: { kind: 'existing', id: '' },
    taskGroup: { kind: 'none' }
  }
}

/**
 * A draft for the office's current Runs in. A new office starts in the workspace in front; an
 * office whose workspace or task group is gone shows that level empty, never a different one.
 */
export function initialRunsInDraft(
  state: AppState,
  runsIn: OfficeRunsIn | null,
  fallbackWorktreeId: string | null
): RunsInDraft {
  const worktreeId = runsIn ? runsIn.worktreeId : fallbackWorktreeId
  const worktree = worktreeId
    ? findOfficeWorktree(state, worktreeId, runsIn?.executionHostId)
    : null
  if (!worktree) {
    return emptyRunsInDraft()
  }
  const groupStillThere =
    runsIn?.taskGroupId !== undefined &&
    // The saved host pinned the row, so it picks the groups too, as the launch does.
    officeTaskGroupChoices(
      state,
      worktree.id,
      runsIn.executionHostId ?? officeRowHost(worktree)
    ).some((group) => group.id === runsIn.taskGroupId)
  return {
    projectGroup: { kind: 'unchanged' },
    repoId: worktree.repoId,
    workspace: { kind: 'existing', id: worktree.id },
    taskGroup:
      groupStillThere && runsIn?.taskGroupId
        ? { kind: 'existing', id: runsIn.taskGroupId }
        : { kind: 'none' }
  }
}

/** Every new name the draft asks for is filled in, and a workspace is chosen. */
export function isRunsInDraftComplete(draft: RunsInDraft): boolean {
  const named = (level: { kind: string; name?: string }): boolean =>
    level.kind !== 'new' || (level.name ?? '').trim().length > 0
  if (!draft.repoId) {
    return true
  }
  return (
    named(draft.projectGroup) &&
    named(draft.taskGroup) &&
    (draft.workspace.kind === 'new' ? named(draft.workspace) : draft.workspace.id !== '')
  )
}

/** A failure carries the draft with each level created so far marked existing, so a retry reuses it. */
type Applied =
  | { ok: true; runsIn: OfficeRunsIn | null }
  | { ok: false; message: string; draft: RunsInDraft }

/**
 * Creates what the draft names as new, top down (project group, then worktree, then task group),
 * moves the project into its chosen group, and returns where the office runs.
 */
export async function applyRunsInDraft(requested: RunsInDraft): Promise<Applied> {
  let draft = requested
  const fail = (key: string, fallback: string): Applied => ({
    ok: false,
    message: translate(key, fallback),
    draft
  })
  if (!draft.repoId) {
    return { ok: true, runsIn: null }
  }
  const store = useAppStore.getState()
  const repo = store.repos.find((candidate) => candidate.id === draft.repoId)
  if (!repo) {
    return fail('office.runsIn.projectMissing', 'That project is no longer in Orca.')
  }
  const hostId = getRepoExecutionHostId(repo)

  let groupId: string | null = null
  if (draft.projectGroup.kind === 'new') {
    const group = await store.createProjectGroup(draft.projectGroup.name.trim(), hostId)
    if (!group) {
      return fail('office.runsIn.groupFailed', 'Could not create the project group.')
    }
    groupId = group.id
    draft = { ...draft, projectGroup: { kind: 'existing', id: group.id } }
  } else if (draft.projectGroup.kind === 'existing') {
    groupId = draft.projectGroup.id
  }
  if (groupId && repo.projectGroupId !== groupId) {
    if (!(await useAppStore.getState().moveProjectToGroup(repo, groupId))) {
      return fail('office.runsIn.moveFailed', 'Could not move the project into that group.')
    }
  }

  let worktreeId = draft.workspace.kind === 'existing' ? draft.workspace.id : ''
  if (draft.workspace.kind === 'new') {
    try {
      const created = await useAppStore
        .getState()
        .createWorktree(
          repo.id,
          draft.workspace.name.trim(),
          undefined,
          'inherit',
          undefined,
          'sidebar'
        )
      worktreeId = created.worktree.id
      draft = { ...draft, workspace: { kind: 'existing', id: worktreeId } }
    } catch {
      return fail('office.runsIn.worktreeFailed', 'Could not create the worktree.')
    }
  }
  if (!worktreeId) {
    return { ok: true, runsIn: null }
  }

  const workspaceHost = projectWorktreeHost(useAppStore.getState(), repo.id, worktreeId) ?? hostId
  let taskGroupId = draft.taskGroup.kind === 'existing' ? draft.taskGroup.id : undefined
  if (draft.taskGroup.kind === 'new') {
    // Waits for the host (or this device) to keep the group, so the office never saves an id
    // that a refused write dropped.
    const created = await useAppStore
      .getState()
      .createAgentTaskGroupWhenSaved(
        agentTaskGroupWorkspaceKey(worktreeId, workspaceHost),
        draft.taskGroup.name
      )
    if (!created) {
      return fail('office.runsIn.taskGroupFailed', 'Could not create the task group.')
    }
    taskGroupId = created
  }
  return {
    ok: true,
    runsIn: {
      worktreeId,
      ...(workspaceHost ? { executionHostId: workspaceHost } : {}),
      ...(taskGroupId ? { taskGroupId } : {})
    }
  }
}
