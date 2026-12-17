import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'

// Ask the owning main process again before switching. A /clear, move or close in flight
// invalidates the click even if a different pane now answers the same address.
export async function confirmItemSession(
  locate: () => Promise<AgentShowResult>,
  superseded: () => boolean
) {
  const first = await locate().catch(() => null)
  if (!first?.openPane || superseded()) {
    return null
  }
  const current = await locate().catch(() => null)
  return !superseded() &&
    current?.openPane &&
    current.kind === first.kind &&
    current.orcaSessionId === first.orcaSessionId &&
    current.openPane.worktreeId === first.openPane.worktreeId &&
    current.openPane.paneKey === first.openPane.paneKey
    ? current
    : null
}
