import {
  REPO_AGENT_ACCOUNT_FIELDS,
  type AgentAccountPinUpdates
} from '../../../../../../../../shared/agent-accounts/agent-account-pin'
import { folderIdOfSelector } from '../../../../../../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RpcCallerScope } from '../../../../../callers/rpc-caller-scope'

/** `--account` on an existing workspace: saved on the one this host resolved for the worker. */
export async function saveWorkerWorkspaceAccountPin(
  runtime: Pick<OrcaRuntimeService, 'updateFolderWorkspace' | 'updateManagedWorktreeMeta'>,
  worktreeId: string | undefined,
  params: AgentAccountPinUpdates,
  writer: RpcCallerScope | undefined,
  onStage: (stage: string) => void
): Promise<void> {
  if (worktreeId === undefined) {
    return
  }
  const pin: AgentAccountPinUpdates = {}
  for (const field of REPO_AGENT_ACCOUNT_FIELDS) {
    if (params[field] !== undefined) {
      pin[field] = params[field]
    }
  }
  if (Object.keys(pin).length === 0) {
    return
  }
  onStage('account_pin')
  const folderWorkspaceId = folderIdOfSelector(worktreeId)
  await (folderWorkspaceId === undefined
    ? runtime.updateManagedWorktreeMeta(`id:${worktreeId}`, pin, writer)
    : runtime.updateFolderWorkspace(folderWorkspaceId, pin, { requireUniqueId: true }))
  onStage('terminal_create')
}
