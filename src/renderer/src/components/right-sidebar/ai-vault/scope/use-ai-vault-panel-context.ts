import { useCallback, useState } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import { useAiVaultPanelWorkspace } from './use-ai-vault-panel-workspace'
import type { AiVaultPanelWorkspace } from './ai-vault-panel-workspace'
import { useAiVaultPanelHostScope } from './ai-vault-host-scope'
import { noteAiVaultHostScopeChosen } from './ai-vault-host-scope-choice'

export function useAiVaultPanelContext(
  workspace: AiVaultPanelWorkspace | undefined,
  confirmAllHosts = false
) {
  const workspaceInfo = useAiVaultPanelWorkspace(workspace)
  const resumeTargetState = useAppStoreFields(
    ['projects', 'settings', 'folderWorkspaces', 'projectGroups', 'repos', 'worktreesByRepo'],
    (state) => state
  )
  const scope = useAiVaultPanelHostScope(workspaceInfo.workspaceId ?? null, resumeTargetState)
  const workspaceId = workspaceInfo.workspaceId
  const [hostChoice, setHostChoice] = useState<{
    workspaceId: string | null
    scope: ExecutionHostScope
  } | null>(null)
  const choiceForWorkspace = hostChoice?.workspaceId === workspaceId ? hostChoice.scope : null
  const chosen = scope.hostScopeOptions.some((option) => option.id === choiceForWorkspace)
    ? choiceForWorkspace
    : null
  const executionHostScope = confirmAllHosts
    ? (chosen ?? scope.defaultExecutionHostScope)
    : scope.executionHostScope
  const chooseScope = scope.onExecutionHostScopeChange
  const onExecutionHostScopeChange = useCallback(
    (next: ExecutionHostScope) => {
      if (confirmAllHosts) {
        setHostChoice({ workspaceId, scope: next })
        noteAiVaultHostScopeChosen(next)
      } else {
        chooseScope(next)
      }
    },
    [chooseScope, confirmAllHosts, workspaceId]
  )
  // Do not mount session listing/search hooks on an implicit all-host fallback or a vanished chosen host.
  if (
    confirmAllHosts &&
    ((executionHostScope === ALL_EXECUTION_HOSTS_SCOPE && chosen !== ALL_EXECUTION_HOSTS_SCOPE) ||
      (choiceForWorkspace !== null && chosen === null))
  ) {
    return {
      needsHostChoice: true as const,
      hostOptions: scope.hostScopeOptions,
      onExecutionHostScopeChange
    }
  }
  return {
    needsHostChoice: false as const,
    workspaceInfo,
    resumeTargetState,
    hostScope: { ...scope, executionHostScope, onExecutionHostScopeChange }
  }
}

export type AiVaultPanelReadyContext = Extract<
  ReturnType<typeof useAiVaultPanelContext>,
  { needsHostChoice: false }
>
