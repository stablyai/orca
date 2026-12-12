import type { HandlerContext } from '../dispatch/dispatch'
import type { AgentAccountPinUpdates } from '../../shared/agent-accounts/agent-account-pin'
import { PROJECT_AGENT_ACCOUNT_PIN_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveWorkspaceAccountPin } from './account-selection'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'

/**
 * `--account` with `--agent claude|codex`: the saved account the workspace's sessions use from now
 * on, which wins over its project's. Undefined when the flag is absent.
 */
export async function readWorkspaceAccountPinFlag(
  ctx: HandlerContext,
  agent: string | undefined
): Promise<AgentAccountPinUpdates | undefined> {
  const query = getOptionalStringFlag(ctx.flags, 'account')
  if (query === undefined) {
    return undefined
  }
  if (!agent) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--account needs --agent claude or --agent codex to say which account it sets.'
    )
  }
  // An older host would drop the pin and still answer ok.
  const status = await ctx.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(PROJECT_AGENT_ACCOUNT_PIN_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca cannot pin a workspace to an account. Update Orca on the computer that runs the workspace. Nothing was changed.'
    )
  }
  const { field, accountId } = await resolveWorkspaceAccountPin(ctx, agent, query)
  return { [field]: accountId }
}

/** Saves `--account` on an existing workspace before a launch there, so the launch, its restarts
 *  and later launches in the workspace all run on it. */
export async function saveWorkspaceAccountPin(
  client: HandlerContext['client'],
  worktree: string,
  pin: AgentAccountPinUpdates
): Promise<void> {
  const folderWorkspaceId = folderIdOfSelector(worktree)
  if (folderWorkspaceId === undefined) {
    await client.call('worktree.set', { worktree, ...pin })
    return
  }
  await client.call('folderWorkspace.update', {
    folderWorkspaceId,
    requireUniqueId: true,
    updates: pin
  })
}
