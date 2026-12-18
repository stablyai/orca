// Whether a kept picker setup still names something that exists: its host (a removed paired
// machine's own WSL hosts go with it), its workspace and its repo.
import type { AppState } from '@/store/types'
import { isRemovedRuntimeHostId } from '@/store/host-catalog/removed-runtime-host-rows'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

type DraftTarget = NonNullable<AgentPickerEntry['draftTarget']>

/** Built from one store read; its workspace and repo sets are built only when a draft names one. */
export function agentPickerDraftTargetAlive(state: AppState): (target: DraftTarget) => boolean {
  let workspaces: Set<string> | undefined
  let repos: Set<string> | undefined
  const hasWorkspace = (id: string) => {
    if (workspaces == null) {
      workspaces = new Set([
        ...Object.values(selectWorktreesByRepo(state) ?? {})
          .flat()
          .map((row) => row.id),
        ...(selectFolderWorkspaces(state) ?? []).map((row) => `folder:${row.id}`)
      ])
    }
    return workspaces.has(id)
  }
  const hasRepo = (id: string) => {
    if (repos == null) {
      repos = new Set((state.repos ?? []).map((repo) => repo.id))
    }
    return repos.has(id)
  }
  return (target) =>
    !(
      state.removedRuntimeEnvironmentIds &&
      isRemovedRuntimeHostId(target.executionHostId, state.removedRuntimeEnvironmentIds)
    ) &&
    (!target.worktreeId || hasWorkspace(target.worktreeId)) &&
    (!target.repoId || hasRepo(target.repoId))
}
