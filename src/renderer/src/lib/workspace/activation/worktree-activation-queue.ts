import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeAgentActivationOutcome } from './worktree-agent-activation-gate'

const inFlightByWorktreeId = new Map<
  string,
  { hostId: ExecutionHostId | null | undefined; gate: Promise<WorktreeAgentActivationOutcome> }
>()

// Serialize recovery per worktree, but never reuse another host's inventory.
export function queueWorktreeActivation(
  worktreeId: string,
  run: (isCurrent: () => boolean) => Promise<WorktreeAgentActivationOutcome>
): Promise<WorktreeAgentActivationOutcome> {
  const existing = inFlightByWorktreeId.get(worktreeId)
  const state = useAppStore.getState()
  const hostId =
    state.activeWorktreeId === worktreeId ? state.activeWorkspaceExecutionHostId : undefined
  if (existing && (hostId === undefined || existing.hostId === hostId)) {
    return existing.gate
  }
  // A round trip to another host can supersede this request even if the selection matches again.
  const isCurrent = (): boolean => {
    if (inFlightByWorktreeId.get(worktreeId)?.gate !== gate) {
      return false
    }
    const current = useAppStore.getState()
    return hostId === undefined
      ? current.activeWorktreeId !== worktreeId
      : current.activeWorktreeId === worktreeId && current.activeWorkspaceExecutionHostId === hostId
  }
  const gate: Promise<WorktreeAgentActivationOutcome> = Promise.resolve(existing?.gate)
    .then<WorktreeAgentActivationOutcome>(() => (isCurrent() ? run(isCurrent) : 'blocked'))
    .finally(() => {
      if (inFlightByWorktreeId.get(worktreeId)?.gate === gate) {
        inFlightByWorktreeId.delete(worktreeId)
      }
    })
  inFlightByWorktreeId.set(worktreeId, { hostId, gate })
  return gate
}
