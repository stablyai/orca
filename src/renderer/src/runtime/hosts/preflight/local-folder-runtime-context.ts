import type { AppState } from '@/store/types'
import { deriveGlobalWindowsRuntimeDefaultFromLegacySettings } from '../../../../../shared/execution-host/project-runtime-legacy-migration'
import {
  resolveProjectExecutionRuntime,
  type ProjectExecutionRuntimeResolution
} from '../../../../../shared/execution-host/project-execution-runtime'
import { localMultiRepoFolderRuntimePreference } from '../../../../../shared/folder-workspaces/folder-workspace-runtime-preference'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getProjectRuntimeFolder } from '../wsl/local-project-runtime-workspace'
import type { LocalProjectRuntimeWslContext } from './local-preflight-context-cache'

type FolderRuntimeState = Pick<
  AppState,
  'activeWorktreeId' | 'projects' | 'repos' | 'settings' | 'worktreesByRepo'
> &
  Partial<Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'activeWorkspaceExecutionHostId'>>

/** A local folder spanning several repos; null for any other workspace. */
export function getMultiRepoFolder(
  state: FolderRuntimeState,
  worktreeId?: string | null
): ReturnType<typeof localMultiRepoFolderRuntimePreference> {
  const targetId = worktreeId ?? state.activeWorktreeId
  const selected = targetId ? getProjectRuntimeFolder(state, targetId) : null
  if (!selected) {
    return null
  }
  return localMultiRepoFolderRuntimePreference(
    {
      folderWorkspaces: selectFolderWorkspaces(state) ?? [],
      projectGroups: state.projectGroups ?? [],
      repos: state.repos
    },
    state.projects,
    selected.workspace.id,
    { ...selected.workspace, executionHostId: selected.hostId, connectionId: selected.connectionId }
  )
}

export function getMultiRepoFolderRuntime(
  state: FolderRuntimeState,
  worktreeId: string | null | undefined,
  appPlatform: NodeJS.Platform,
  wslContext: LocalProjectRuntimeWslContext
): ProjectExecutionRuntimeResolution | undefined {
  const folder = getMultiRepoFolder(state, worktreeId)
  return folder
    ? resolveProjectExecutionRuntime({
        appPlatform,
        // The id a runtime resolved without a project uses.
        projectId: 'local-project',
        projectRuntimePreference: folder.preference,
        globalWindowsRuntimeDefault:
          state.settings?.localWindowsRuntimeDefault ??
          deriveGlobalWindowsRuntimeDefaultFromLegacySettings(state.settings).defaultRuntime,
        wslAvailable: wslContext.wslAvailable,
        availableWslDistros: wslContext.availableWslDistros
      })
    : undefined
}
