import { createContext, useState } from 'react'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '../../../../shared/worktree/types'

type CommandWorkspace = Worktree & { instanceId: string }
type CommandScope = { projectId: string; expectedRuntimeId: string }

export function useCommandWorkspace(
  { projectId, expectedRuntimeId }: CommandScope,
  draftId: string,
  available: boolean,
  clearPreview?: () => void
) {
  const rows = useAppStateValue((state) => selectWorktreesByRepo(state)?.[projectId])
  const targets =
    rows?.filter((workspace): workspace is CommandWorkspace =>
      Boolean(
        workspace.instanceId &&
        !workspace.isArchived &&
        !workspace.runtimeOwnerEnvironmentId &&
        (!workspace.hostId || workspace.hostId === 'local')
      )
    ) ?? []
  const [selection, setSelection] = useState<{
    projectId: string
    draftId: string
    instanceId: string
  }>()
  const workspace =
    selection?.projectId === projectId && selection.draftId === draftId
      ? targets.find(({ instanceId }) => instanceId === selection.instanceId)
      : undefined
  if (
    !available ||
    typeof window === 'undefined' ||
    !window.api.pipelineOwner?.prepareCommandFile
  ) {
    return undefined
  }
  return {
    projectId,
    expectedRuntimeId,
    workspace,
    targets,
    previewWorkspace: workspace && {
      workspaceId: workspace.id,
      workspaceInstanceId: workspace.instanceId
    },
    selectWorkspace: (instanceId: string) => {
      setSelection({ projectId, draftId, instanceId })
      clearPreview?.()
    }
  }
}

export const PipelineCommandWorkspace =
  createContext<ReturnType<typeof useCommandWorkspace>>(undefined)
