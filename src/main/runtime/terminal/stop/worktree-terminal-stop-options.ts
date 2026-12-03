import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { teardownRpcDeadline } from '../../workspaces/removal/worktree-teardown-deadline'
import type { WorktreePtyHostFence } from '../../workspaces/removal/worktree-pty-host-fence'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'

export function resolveWorktreeHostFence(
  worktree: { id: string; repoId?: string } & Parameters<typeof getWorktreeExecutionHostId>[0],
  getRepo?: (repoId: string) => Repo | undefined
): WorktreePtyHostFence {
  const repo = worktree.repoId ? getRepo?.(worktree.repoId) : undefined
  const parsedHost = parseExecutionHostId(getWorktreeExecutionHostId(worktree, repo))
  return parsedHost?.kind === 'runtime'
    ? { resolvedRuntimeEnvironmentId: parsedHost.environmentId }
    : { resolvedConnectionId: parsedHost?.kind === 'ssh' ? parsedHost.targetId : null }
}

export type WorktreeTerminalStopOptions = {
  deadline?: number
  /** Past the deadline, still send each remaining PTY a stop without waiting on it. Only for a
   *  caller giving the PTYs up for good: the stop is recorded and may land after it returns. */
  requestStopsPastDeadline?: boolean
  stopPty?: (
    ptyId: string,
    stop: () => Promise<boolean>
  ) => Promise<{ stopped: boolean; owner: boolean }>
  /** Authoritative id for an orphan whose selector no longer resolves. */
  resolvedWorktreeId?: string
  resolvedConnectionId?: string | null
  resolvedRuntimeEnvironmentId?: string
}

export async function stopWorktreePty(
  ptyController: RuntimePtyController | null | undefined,
  ptyId: string,
  deadline: number | undefined
): Promise<boolean> {
  if (deadline !== undefined && Date.now() >= deadline) {
    return false
  }
  try {
    // Why: terminal.stop is a durable receipt; wait for provider exit so onPtyExit de-persists the tab before returning.
    if (ptyController?.stopAndWait) {
      // Why: the RPC deadline makes shutdown/list RPCs settle before the sweep deadline.
      if (deadline !== undefined) {
        return await ptyController.stopAndWait(ptyId, {
          deadlineMs: teardownRpcDeadline(deadline)
        })
      }
      return await ptyController.stopAndWait(ptyId)
    }
    return Boolean(ptyController?.kill(ptyId))
  } catch (error) {
    // A worktree sweep is best-effort per PTY; continue after provider errors.
    console.warn(`[runtime] failed to stop terminal ${ptyId}`, error)
    return false
  }
}

export function requestWorktreePtyStopWithoutWaiting(
  ptyController: RuntimePtyController | null | undefined,
  ptyId: string
): void {
  try {
    ptyController?.kill(ptyId)
  } catch (error) {
    console.warn(`[runtime] failed to request a stop for terminal ${ptyId}`, error)
  }
}
