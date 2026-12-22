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
  run: () => Promise<WorktreeAgentActivationOutcome>
): Promise<WorktreeAgentActivationOutcome> {
  const existing = inFlightByWorktreeId.get(worktreeId)
  const state = useAppStore.getState()
  const hostId =
    state.activeWorktreeId === worktreeId ? state.activeWorkspaceExecutionHostId : undefined
  if (existing && (hostId === undefined || existing.hostId === hostId)) {
    return existing.gate
  }
  const start = async (): Promise<WorktreeAgentActivationOutcome> => {
    if (existing) {
      await existing.gate
      const current = useAppStore.getState()
      if (
        current.activeWorktreeId !== worktreeId ||
        current.activeWorkspaceExecutionHostId !== hostId
      ) {
        return 'blocked'
      }
    }
    return run()
  }
  const gate = start().finally(() => {
    if (inFlightByWorktreeId.get(worktreeId)?.gate === gate) {
      inFlightByWorktreeId.delete(worktreeId)
    }
  })
  inFlightByWorktreeId.set(worktreeId, { hostId, gate })
  return gate
}
