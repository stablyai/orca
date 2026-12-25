import { useCallback, useMemo, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getExecutionHostLabel,
  toRuntimeExecutionHostId,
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
  const webBrowse = confirmAllHosts && isWebClientLocation()
  const paired = webBrowse ? getActiveWebEnvironmentOrNull('loaded') : null
  const pairedId = paired ? toRuntimeExecutionHostId(paired.id) : null
  const pairedLabel = paired?.name.trim()
  // The browser bridge lists only its paired server and rejects all-host text searches.
  const hostOptions = useMemo(
    () =>
      webBrowse
        ? pairedId
          ? [{ id: pairedId, label: pairedLabel || getExecutionHostLabel(pairedId) }]
          : []
        : scope.hostScopeOptions,
    [webBrowse, pairedId, pairedLabel, scope.hostScopeOptions]
  )
  const [hostChoice, setHostChoice] = useState<{
    workspaceId: string | null
    scope: ExecutionHostScope
  } | null>(null)
  const choiceForWorkspace = hostChoice?.workspaceId === workspaceId ? hostChoice.scope : null
  const chosen = hostOptions.some((option) => option.id === choiceForWorkspace)
    ? choiceForWorkspace
    : null
  const executionHostScope = confirmAllHosts
    ? (chosen ?? scope.defaultExecutionHostScope)
    : scope.executionHostScope
  const chooseScope = scope.onExecutionHostScopeChange
  const onExecutionHostScopeChange = useCallback(
    (next: ExecutionHostScope) => {
      if (confirmAllHosts) {
        if (!hostOptions.some((option) => option.id === next)) {
          return
        }
        if (webBrowse) {
          const current = getActiveWebEnvironmentOrNull('loaded')
          if (!current || next !== toRuntimeExecutionHostId(current.id)) {
            return
          }
        }
        setHostChoice({ workspaceId, scope: next })
        noteAiVaultHostScopeChosen(next)
      } else {
        chooseScope(next)
      }
    },
    [chooseScope, confirmAllHosts, hostOptions, webBrowse, workspaceId]
  )
  // Do not mount session listing/search hooks on an implicit all-host fallback or a vanished chosen host.
  if (
    confirmAllHosts &&
    ((executionHostScope === ALL_EXECUTION_HOSTS_SCOPE && chosen !== ALL_EXECUTION_HOSTS_SCOPE) ||
      (choiceForWorkspace !== null && chosen === null) ||
      !hostOptions.some((option) => option.id === executionHostScope))
  ) {
    return {
      needsHostChoice: true as const,
      hostOptions,
      onExecutionHostScopeChange
    }
  }
  return {
    needsHostChoice: false as const,
    workspaceInfo,
    resumeTargetState,
    hostScope: {
      ...scope,
      hostScopeOptions: hostOptions,
      executionHostScope,
      onExecutionHostScopeChange
    }
  }
}

export type AiVaultPanelReadyContext = Extract<
  ReturnType<typeof useAiVaultPanelContext>,
  { needsHostChoice: false }
>
