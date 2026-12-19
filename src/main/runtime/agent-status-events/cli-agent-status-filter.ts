import { getSshTargetIdForExecutionHost } from '../../../shared/execution-host/execution-host'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import type { OrcaRuntimeService } from '../orca-runtime'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import type { AgentStatusEventFilter } from './agent-status-subscriptions'

export async function resolveCliAgentStatusFilter(
  runtime: Pick<OrcaRuntimeService, 'showManagedWorktree' | 'listTerminals'>,
  { worktree, terminal }: { worktree?: string; terminal?: string }
): Promise<AgentStatusEventFilter> {
  const resolved = worktree
    ? await runtime.showManagedWorktree(worktree, undefined, { matchFolders: true })
    : undefined
  if (terminal) {
    const { terminals } = await runtime.listTerminals(worktree, 1, {
      handles: [terminal],
      includeVisualLayouts: false,
      takes: isOwnerFiled
    })
    if (!terminals.some(({ handle }) => handle === terminal)) {
      throw Object.assign(new Error('The selected terminal was not found on this host.'), {
        code: 'terminal_not_found'
      })
    }
  }
  return {
    workspace: resolved && {
      key: worktreeIdentityKey(resolved.id),
      connectionId: getSshTargetIdForExecutionHost(resolved.hostId)
    },
    terminal
  }
}
