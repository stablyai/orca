import { useAppStoreFieldsWhen } from '../../../store/use-app-store-keys'
import type { AppState } from '../../../store/types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { workspaceOwnerHostId, workspaceRowOwnerKeys } from './workspace-row-owner-host'

export function selectWorkspaceRuntimeEnvironmentId(
  state: Pick<AppState, (typeof workspaceRowOwnerKeys)[number]>,
  worktreeId: string | null | undefined
): string | null {
  const host = worktreeId ? parseExecutionHostId(workspaceOwnerHostId(state, worktreeId)) : null
  return host?.kind === 'runtime' ? host.environmentId : null
}

export function useWorkspaceRuntimeEnvironmentId(
  worktreeId: string | null | undefined
): string | null {
  return useAppStoreFieldsWhen(
    Boolean(worktreeId),
    workspaceRowOwnerKeys,
    (state) => selectWorkspaceRuntimeEnvironmentId(state, worktreeId),
    null
  )
}
