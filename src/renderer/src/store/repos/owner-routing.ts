import type { AppState } from '../types'
import { FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { FolderWorkspacePathStatus } from '../../../../shared/folder-workspaces/folder-workspace-path-status'
import { assertRuntimeEnvironmentCapability } from '../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { translate } from '@/i18n/i18n'

export function getRuntimeEnvironmentDisplayName(state: AppState, environmentId: string): string {
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  return environment?.name || environmentId
}

export async function fetchRuntimeAddProjectPathStatus(args: {
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>
  path: string
}): Promise<FolderWorkspacePathStatus | null> {
  await assertRuntimeEnvironmentCapability(
    args.target.environmentId,
    FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY,
    translate(
      'auto.store.slices.repos.2975400634',
      'Update Kairo server to open non-Git folders on this runtime.'
    ),
    15_000
  )
  try {
    const { status } = await callRuntimeRpc<{ status: FolderWorkspacePathStatus }>(
      args.target,
      'folderWorkspace.getPathStatus',
      { scope: 'path', path: args.path },
      { timeoutMs: 15_000 }
    )
    return status
  } catch (err) {
    console.warn('Failed to check runtime folder path status:', err)
    return null
  }
}
