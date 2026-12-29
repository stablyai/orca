import type { ItemDetailMetadataEffectsModel } from '../item-detail/use-mobile-tasks-item-detail-metadata-effects'
import { useMobileTasksWorkspaceCreateActions } from './use-mobile-tasks-workspace-create-actions'
import {
  useMobileTasksWorkspaceCreateProjection,
  type WorkspaceCreateProjection
} from './use-mobile-tasks-workspace-create-projection'
import { useMobileTasksWorkspaceSourceEffects } from './use-mobile-tasks-workspace-source-effects'
import { useMobileTasksWorkspaceSparseActions } from './use-mobile-tasks-workspace-sparse-actions'
import { useMobileTasksWorkspaceSshState } from './use-mobile-tasks-workspace-ssh-state'
import type { WorkspaceCreationState } from './use-workspace-creation-state'

/** What creating a workspace takes from the Tasks screen; nothing else of the screen reaches it. */
export type WorkspaceCreationScreen = Pick<
  ItemDetailMetadataEffectsModel,
  | 'clearItemFailure'
  | 'client'
  | 'hostCapabilities'
  | 'hostId'
  | 'repoHostLabels'
  | 'repos'
  | 'router'
  | 'runtimeTaskSettings'
  | 'setActionItem'
  | 'setError'
  | 'setMergeMethodTaskItem'
  | 'setPendingHostedMerge'
  | 'setPendingHostedStateChange'
  | 'setRuntimeTaskSettings'
  | 'taskStateHydrated'
  | 'tasksSupported'
  | 'trustedOrcaHooks'
  | 'workspaceRepos'
>

export type WorkspaceCreationModel = WorkspaceCreationScreen &
  WorkspaceCreationState &
  WorkspaceCreateProjection

/** Owns "create workspace" for a task: the form, its reads, SSH, setup trust and the create itself. */
export function useWorkspaceCreation(
  screen: WorkspaceCreationScreen,
  state: WorkspaceCreationState
) {
  const projection = useMobileTasksWorkspaceCreateProjection({ ...screen, ...state })
  const model = { ...screen, ...state, ...projection }
  useMobileTasksWorkspaceSourceEffects(model)
  const sparse = useMobileTasksWorkspaceSparseActions(model)
  const ssh = useMobileTasksWorkspaceSshState(model)
  const { createWorkspace } = useMobileTasksWorkspaceCreateActions({ ...model, ...ssh })
  return { ...state, ...projection, ...sparse, ...ssh, createWorkspace }
}

export type WorkspaceCreation = ReturnType<typeof useWorkspaceCreation>

/** What an item needs to offer "Start workspace". */
export type StartWorkspaceActions = Pick<WorkspaceCreation, 'creatingKey' | 'startWorkspaceFor'>
