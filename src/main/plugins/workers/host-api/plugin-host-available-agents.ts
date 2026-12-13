import { z } from 'zod'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { PluginHostCallError } from './plugin-host-call-scope'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'

const shownWorktree = lazyZodSchema(() =>
  z.object({
    worktree: z.object({
      id: z.string(),
      hostId: z.string().optional(),
      identity: z.object({ key: z.string(), executionHostId: z.string() }).optional()
    })
  })
)
const installedAgents = lazyZodSchema(() =>
  z.object({
    agents: z.array(z.string()),
    settings: z.object({ disabledTuiAgents: z.array(z.string()) })
  })
)

/** Where `preflight.installedAgents` reads: a checkout names its own host, and a folder's is the
 *  runtime's to derive, from its explicit host, its connection or its group. */
async function detectionTarget(call: PluginRuntimeRpc, workspaceId: string) {
  if (parseWorkspaceKey(workspaceId)?.type === 'folder') {
    return { worktreeId: workspaceId }
  }
  const selector = workspaceId.startsWith('identity:') ? workspaceId : `id:${workspaceId}`
  const { worktree } = shownWorktree.parse(await call('worktree.show', { worktree: selector }))
  const matches = workspaceId.startsWith('identity:')
    ? worktree.identity?.key === workspaceId.slice('identity:'.length)
    : worktree.id === workspaceId
  const host = parseExecutionHostId(worktree.identity?.executionHostId ?? worktree.hostId)
  if (!matches || !host || (worktree.hostId && worktree.hostId !== host.id)) {
    throw new PluginHostCallError('conflict', 'the workspace execution host changed')
  }
  return { worktreeId: worktree.id, worktreeHostId: host.id }
}

/** The agents the app itself lists for the workspace: the inventory read runs on the workspace's
 *  own host, a managed SSH server included, where the detection probe would answer from here. */
export async function availableWorkspaceAgents(
  services: Pick<PluginHostServices, 'runtimeRpc'>,
  workspaceId: string
): Promise<{ agents: { id: string; label: string }[] }> {
  const call = services.runtimeRpc
  if (!call) {
    throw new PluginHostCallError('unavailable', 'this Orca host cannot discover agents')
  }
  const listed = installedAgents.parse(
    await call('preflight.installedAgents', await detectionTarget(call, workspaceId))
  )
  const disabled = new Set(listed.settings.disabledTuiAgents)
  return {
    agents: [...new Set(listed.agents)]
      .filter(isTuiAgent)
      .filter((id) => !disabled.has(id))
      .map((id) => ({ id, label: formatAgentTypeLabel(id) }))
  }
}
