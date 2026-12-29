import type { HandlerContext } from '../dispatch/dispatch'
import {
  AGENT_ACCOUNT_ID_PATTERN,
  agentAccountPinField,
  type AgentAccountPinUpdates
} from '#shared/agent-accounts/agent-account-pin'
import { PROJECT_AGENT_ACCOUNT_PIN_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/account-runtime-capabilities'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveWorkspaceAccountPin } from './account-selection'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'

/**
 * `--account` with `--agent claude|codex`: the saved account the workspace's sessions use from now
 * on, which wins over its project's. Undefined when the flag is absent.
 */
export async function readWorkspaceAccountPinFlag(
  ctx: HandlerContext,
  agent: string | undefined
): Promise<AgentAccountPinUpdates | undefined> {
  const query = getPresentNonBlankStringFlag(ctx.flags, 'account')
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
  const status = await ctx.client.call('status.get')
  if (!status.result.capabilities?.includes(PROJECT_AGENT_ACCOUNT_PIN_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca cannot pin a workspace to an account. Update Orca on the computer that runs the workspace. Nothing was changed.'
    )
  }
  const { field, accountId } = await resolveWorkspaceAccountPin(ctx, agent, query).catch(
    (error: unknown) => {
      // A replay must resend the accepted pin; an account removed since then no longer resolves.
      const replay = ctx.flags.has('retry-request') || ctx.flags.has('retry-launch')
      const gone = error instanceof RuntimeClientError && error.message.startsWith('No managed ')
      if (!replay || !gone || (agent !== 'claude' && agent !== 'codex')) {
        throw error
      }
      if (!AGENT_ACCOUNT_ID_PATTERN.test(query)) {
        throw error
      }
      return { field: agentAccountPinField(agent), accountId: query }
    }
  )
  return { [field]: accountId }
}

/** Saves `--account` on an existing workspace before a launch there, so the launch, its restarts
 *  and later launches in the workspace all run on it. */
export async function saveWorkspaceAccountPin(
  client: HandlerContext['client'],
  worktree: string,
  pin: AgentAccountPinUpdates
): Promise<void> {
  // Clearing a pin works anywhere, as the host allows; only an assignment is refused on SSH.
  if (Object.values(pin).some((accountId) => typeof accountId === 'string')) {
    await refuseSshWorkspaceAccountPin(client, worktree)
  }
  const folderWorkspaceId = folderIdOfSelector(worktree)
  if (folderWorkspaceId === undefined) {
    await client.call('worktree.set', { worktree, ...pin })
    return
  }
  const updated = await client.call('folderWorkspace.update', {
    folderWorkspaceId,
    requireUniqueId: true,
    updates: pin
  })
  if (!updated.result.folderWorkspace) {
    throw new RuntimeClientError(
      'selector_not_found',
      `Folder workspace ${folderWorkspaceId} no longer exists. Nothing was changed.`
    )
  }
}

// SSH terminals sign in on the remote machine and never read a host account pin.
async function refuseSshWorkspaceAccountPin(
  client: HandlerContext['client'],
  worktree: string
): Promise<void> {
  const record = (await client.call('worktree.show', { worktree })).result.worktree
  // A folder workspace's repoId names its project group, not a saved repo; its projected hostId decides.
  const repo =
    record.hostId !== undefined || projectGroupIdFromRepoId(record.repoId) !== null
      ? undefined
      : (await client.call('repo.show', { repo: `id:${record.repoId}` })).result.repo
  if (parseExecutionHostId(getWorktreeExecutionHostId(record, repo))?.kind === 'ssh') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--account cannot pin an SSH workspace; its agents sign in on the remote machine. Nothing was changed.'
    )
  }
}
