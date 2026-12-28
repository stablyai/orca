import {
  AGENT_HOOK_WRITE_TARGETS,
  normalizeAgentHookWriteTarget,
  type AgentHookWriteTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

type Removal = { pending?: Promise<void> }
const latest = new Map<AgentHookWriteTarget, Removal>()
const wslRevisions = new Map<AgentHookWriteTarget, number>()

export function wslHookLaunchRevision(agent: AgentHookWriteTarget): number {
  return wslRevisions.get(agent) ?? 0
}

export function recordHookRemoval(
  agents: readonly AgentHookWriteTarget[] | undefined,
  settled: Promise<void>,
  scope: 'native' | 'all' = agents ? 'native' : 'all'
): void {
  const removal: Removal = { pending: settled }
  for (const agent of agents ?? AGENT_HOOK_WRITE_TARGETS) {
    latest.set(agent, removal)
    // Native hook checkboxes are local. Master Off and disabling an agent also apply to WSL.
    if (scope === 'all') {
      wslRevisions.set(agent, wslHookLaunchRevision(agent) + 1)
    }
  }
  void settled.then(() => {
    removal.pending = undefined
  })
}

// Re-enabling an agent must not revive a launch started before its last removal.
export function captureAgentHookLaunch(agent: TuiAgent, isWsl = false): () => boolean {
  const target = normalizeAgentHookWriteTarget(agent)
  const current = () => target && (isWsl ? wslHookLaunchRevision(target) : latest.get(target))
  const removal = current()
  return () => target !== null && current() === removal
}

// Codex uses a separate write queue. Other installers already serialize with removals.
export function pendingCodexHookRemoval(): Promise<void> | undefined {
  return latest.get('codex')?.pending
}

let ompRefresh: Promise<void> | undefined

// Count the lazy import: a shell can open before the extension service is ready.
export async function trackOmpHookRefresh(refresh: Promise<void>): Promise<void> {
  ompRefresh = refresh
  try {
    await refresh
  } finally {
    if (ompRefresh === refresh) {
      ompRefresh = undefined
    }
  }
}

export function pendingOmpHookRefresh(): Promise<void> | undefined {
  return ompRefresh
}

let openCodeRefresh: (() => Promise<void>) | undefined

// An existing overlay can need the desktop upgrade before the first window is shown.
export function scheduleOpenCodeHookRefresh(
  refresh: () => Promise<void>,
  defer?: (start: () => void) => void
): void {
  const start = memoizeSuccessfulLoad(async () => {
    try {
      await refresh()
    } catch (error) {
      console.warn('[opencode] Failed to refresh status plugins:', error)
    } finally {
      if (openCodeRefresh === start) {
        openCodeRefresh = undefined
      }
    }
  })
  openCodeRefresh = start
  if (defer) {
    defer(() => {
      void start()
    })
  } else {
    void start()
  }
}

export function ensureOpenCodeHookRefresh(): Promise<void> | undefined {
  return openCodeRefresh?.()
}

export function hasPendingOpenCodeHookRefresh(): boolean {
  return !!openCodeRefresh
}
