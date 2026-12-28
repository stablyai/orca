import {
  AGENT_HOOK_WRITE_TARGETS,
  normalizeAgentHookWriteTarget,
  type AgentHookWriteTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

type Removal = { pending?: Promise<void> }
const latest = new Map<AgentHookWriteTarget, Removal>()

export function recordHookRemoval(
  agents: readonly AgentHookWriteTarget[] | undefined,
  settled: Promise<void>
): void {
  const removal: Removal = { pending: settled }
  for (const agent of agents ?? AGENT_HOOK_WRITE_TARGETS) {
    latest.set(agent, removal)
  }
  void settled.then(() => {
    removal.pending = undefined
  })
}

// Re-enabling an agent must not revive a launch started before its last removal.
export function captureAgentHookLaunch(agent: TuiAgent): () => boolean {
  const target = normalizeAgentHookWriteTarget(agent)
  const removal = target && latest.get(target)
  return () => target !== null && latest.get(target) === removal
}

// Codex uses a separate write queue. Other installers already serialize with removals.
export function pendingCodexHookRemoval(): Promise<void> | undefined {
  return latest.get('codex')?.pending
}
