import type { AgentTerminalLaunchCompletion } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'

type PendingLaunches = { count: number; seeds: Set<() => void> }

const pendingByWorktreeByEnvironment = new Map<string, Map<string, PendingLaunches>>()

/** The host answers "empty" while it is still creating the agent's tab; `seed` then runs only if no launch opens one. */
export function seedOnlyIfAgentLaunchFails(
  environmentId: string,
  worktreeId: string,
  seed: () => void
): boolean {
  const pending = pendingByWorktreeByEnvironment.get(environmentId)?.get(worktreeId)
  pending?.seeds.add(seed)
  return pending !== undefined
}

export async function launchAgentAsFirstTerminal<T extends AgentTerminalLaunchCompletion>(
  environmentId: string,
  worktreeId: string,
  launch: () => Promise<T>
): Promise<T> {
  const byWorktree = pendingByWorktreeByEnvironment.get(environmentId) ?? new Map()
  pendingByWorktreeByEnvironment.set(environmentId, byWorktree)
  const pending: PendingLaunches = byWorktree.get(worktreeId) ?? { count: 0, seeds: new Set() }
  byWorktree.set(worktreeId, pending)
  pending.count++
  let opened = false
  try {
    const result = await launch()
    opened = result.outcome.status !== 'failed'
    return result
  } finally {
    if (opened) {
      pending.seeds.clear()
    }
    if (--pending.count === 0) {
      byWorktree.delete(worktreeId)
      if (byWorktree.size === 0) {
        pendingByWorktreeByEnvironment.delete(environmentId)
      }
      pending.seeds.forEach((seed) => seed())
    }
  }
}
