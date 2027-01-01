import type { OrchestrationAddressableAgent } from './structured-worker-group-addressing'

// Resolve per-recipient mail at send-time; candidates are Run-scoped except explicit @worktree addresses, never host-wide.

export function isGroupAddress(to: string): boolean {
  return to.startsWith('@')
}

export function resolveGroupAddress(
  to: string,
  senderHandle: string,
  terminals: readonly OrchestrationAddressableAgent[],
  getAgentStatus: (handle: string) => string | null
): string[] {
  if (!isGroupAddress(to)) {
    return [to]
  }

  const group = to.toLowerCase()

  if (group === '@all') {
    return terminals.map((t) => t.handle).filter((h) => h !== senderHandle)
  }

  if (group === '@idle') {
    return terminals
      .filter((t) => t.handle !== senderHandle && getAgentStatus(t.handle) === 'idle')
      .map((t) => t.handle)
  }

  if (group.startsWith('@worktree:')) {
    const worktreeId = to.slice('@worktree:'.length)
    return terminals
      .filter((t) => t.handle !== senderHandle && t.worktreeId === worktreeId)
      .map((t) => t.handle)
  }

  // Agent groups use host-resolved identity so titles cannot redirect mail; an unknown name matches nobody.
  const agentName = group.slice(1)
  const agentId = agentName === 'mimo' ? 'mimo-code' : agentName
  return terminals
    .filter((t) => t.handle !== senderHandle && t.agentIdentity === agentId)
    .map((t) => t.handle)
}
