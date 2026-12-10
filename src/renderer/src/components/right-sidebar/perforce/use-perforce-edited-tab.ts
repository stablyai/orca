import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getRepoSshConnectionId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { usePerforceOpenedForEdit } from './perforce-opened-files'
import { usePerforceSettings } from './use-perforce-settings'
import { usePerforceWorkspace } from './use-perforce-workspace'
import { usePerforceWorkspaceTarget } from '@/lib/perforce-workspace-target'

/** True when an editor tab's file is opened for edit in a Perforce workspace (shown as an "E" prefix). */
export function usePerforceEditedTab(
  file: { mode: string; relativePath: string; isDirty: boolean; worktreeId: string },
  worktreePath: string | null,
  repo: Repo | null | undefined,
  hostId: ExecutionHostId | undefined
): boolean {
  const settings = usePerforceSettings()
  const target = usePerforceWorkspaceTarget(
    file.worktreeId,
    worktreePath,
    // Why: an SSH folder project may name its host only in executionHostId, as the panel resolves it.
    repo ? (getRepoSshConnectionId(repo) ?? undefined) : undefined,
    hostId
  )
  const { isPerforce } = usePerforceWorkspace(
    target,
    file.mode === 'edit' && Boolean(repo && isFolderRepo(repo))
  )
  return usePerforceOpenedForEdit(
    target,
    file.relativePath.replaceAll('\\', '/'),
    isPerforce && settings.showEditedTabPrefix,
    file.isDirty,
    settings.refreshIntervalSeconds
  )
}
