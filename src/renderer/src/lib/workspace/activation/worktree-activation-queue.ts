import { useAppStore } from '@/store/index'
import type { WorktreeAgentActivationOutcome } from './worktree-agent-activation-gate'
import { resolveActivationPtyListScope } from './worktree-activation-pty-inventory'

const inFlightByWorktreeId = new Map<
  string,
  { connectionId: string | null; gate: Promise<WorktreeAgentActivationOutcome> }
>()

export function queueWorktreeActivation(
  worktreeId: string,
  run: (isCurrent: () => boolean) => Promise<WorktreeAgentActivationOutcome>
): Promise<WorktreeAgentActivationOutcome> {
  // A mobile wake can outlive desktop selection. Only the owner of the PTY inventory matters.
  const inventoryConnection = () =>
    resolveActivationPtyListScope(useAppStore.getState(), worktreeId)?.connectionId
  const connectionId = inventoryConnection()
  if (connectionId === undefined) {
    // A paired host still supersedes the previous inventory, even on a round trip.
    inFlightByWorktreeId.delete(worktreeId)
    return Promise.resolve('blocked')
  }
  const existing = inFlightByWorktreeId.get(worktreeId)
  if (existing?.connectionId === connectionId) {
    return existing.gate
  }
  // Supersede a different host immediately, even when its inventory request is stalled.
  const isCurrent = (): boolean =>
    inFlightByWorktreeId.get(worktreeId)?.gate === gate && inventoryConnection() === connectionId
  const gate: Promise<WorktreeAgentActivationOutcome> = Promise.resolve()
    .then<WorktreeAgentActivationOutcome>(() => (isCurrent() ? run(isCurrent) : 'blocked'))
    .catch((error: unknown) => {
      console.warn('[worktree-activation] recovery failed', error)
      return 'blocked' as const
    })
    .finally(() => {
      if (inFlightByWorktreeId.get(worktreeId)?.gate === gate) {
        inFlightByWorktreeId.delete(worktreeId)
      }
    })
  inFlightByWorktreeId.set(worktreeId, { connectionId, gate })
  return gate
}
