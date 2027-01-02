import {
  agentAccountPinField,
  REPO_AGENT_ACCOUNT_FIELDS,
  type AgentAccountPinUpdates
} from '#shared/agent-accounts/agent-account-pin'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeWorkspacesPart } from '../../../../../../workspaces/runtime-workspaces-part'
import type { RpcCallerScope } from '../../../../../callers/rpc-caller-scope'
import { assertHostAccountPinUpdates } from '../../../../../../../providers/accounts/workspace-account-pin'

/** `--account` sets only the started agent's account; another provider's pin is never written here. */
export function assertWorkerAccountPinForAgent(
  params: AgentAccountPinUpdates,
  agent: TuiAgent | undefined
): void {
  const own = agent === 'claude' || agent === 'codex' ? agentAccountPinField(agent) : undefined
  const foreign = REPO_AGENT_ACCOUNT_FIELDS.filter(
    (field) => params[field] !== undefined && field !== own
  )
  if (foreign.length > 0) {
    throw new OrchestrationError(
      'invalid_argument',
      `--account sets only the account of the agent being started; ${foreign.join(', ')} does not belong to it.`
    )
  }
}

/** `--account` on an existing workspace: saved on the one this host resolved for the worker. A new
 *  worktree carries the pin into its creation, so it is only checked here, before any side effect. */
export async function saveWorkerWorkspaceAccountPin(
  runtime: Pick<OrcaRuntimeService, 'updateFolderWorkspace'> & {
    parts: { workspaces: Pick<RuntimeWorkspacesPart, 'updateManagedWorktreeMeta'> }
  },
  worktreeId: string | undefined,
  params: AgentAccountPinUpdates,
  writer: RpcCallerScope | undefined,
  onStage: (stage: string) => void
): Promise<void> {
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
  assertHostAccountPinUpdates(pin, worktreeId === undefined ? {} : undefined)
  if (worktreeId === undefined) {
    onStage('terminal_create')
    return
  }
  const folderWorkspaceId = folderIdOfSelector(worktreeId)
  if (folderWorkspaceId === undefined) {
    await runtime.parts.workspaces.updateManagedWorktreeMeta(`id:${worktreeId}`, pin, writer)
  } else if (
    !(await runtime.updateFolderWorkspace(folderWorkspaceId, pin, { requireUniqueId: true }))
  ) {
    // A folder removed meantime saves nothing; the worker must not start on another account.
    throw new Error('selector_not_found')
  }
  onStage('terminal_create')
}
