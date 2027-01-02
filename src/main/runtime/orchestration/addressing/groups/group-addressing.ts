import { isReservedCustomAcpAgentId } from '#shared/acp/custom-acp-agent-id'
import type { OrchestrationAddressableAgent } from './structured-worker-group-addressing'

// Resolve per-recipient mail at send-time; candidates are Run-scoped except explicit @worktree addresses, never host-wide.

export function isGroupAddress(to: string): boolean {
  return to.startsWith('@')
}

export function resolveGroupAddress(
  to: string,
  senderHandle: string,
  terminals: readonly OrchestrationAddressableAgent[],
  getAgentStatus: (handle: string) => string | null,
  isCustomAgent: (agentId: string) => boolean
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
  const rawAgentName = to.slice(1)
  if (!rawAgentName) {
    return []
  }
  // Custom ACP ids are case-sensitive; exact candidates or configured custom ids must never fold to a lowercase agent.
  if (terminals.some((t) => t.agentIdentity === rawAgentName)) {
    return terminals
      .filter((t) => t.handle !== senderHandle && t.agentIdentity === rawAgentName)
      .map((t) => t.handle)
  }
  if (isCustomAgent(rawAgentName)) {
    return []
  }
  const lowerAgentName = group.slice(1)
  const builtInAgentId =
    lowerAgentName === 'mimo'
      ? 'mimo-code'
      : isReservedCustomAcpAgentId(lowerAgentName)
        ? lowerAgentName
        : null
  if (!builtInAgentId) {
    return []
  }
  return terminals
    .filter((t) => t.handle !== senderHandle && t.agentIdentity === builtInAgentId)
    .map((t) => t.handle)
}
