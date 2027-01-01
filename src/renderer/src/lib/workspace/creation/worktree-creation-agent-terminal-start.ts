import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { awaitAgentLaunchPaneStart } from '@/lib/agent-session/launch/pane/agent-launch-pane-start'
import { useAppStore } from '@/store/index'

// Below the 15s owner-window delivery timeout, so a silent pane still returns the hand-over hint.
const SEEDED_AGENT_SPAWN_TIMEOUT_MS = 10_000

/**
 * Watch the renderer-seeded agent terminal's first spawn. The tab's pane reports its PTY when the
 * spawn succeeds, or null when it fails; an absent tab or a pane that never starts stays unconfirmed.
 */
export function watchSeededAgentTerminalStart(worktreeId: string, agent: string): Promise<boolean> {
  const state = useAppStore.getState()
  const tabs = state.tabsByWorktree[worktreeId] ?? []
  const tab =
    tabs.find(
      (candidate) =>
        candidate.launchAgent === agent && state.pendingStartupByTabId[candidate.id] !== undefined
    ) ?? [...tabs].reverse().find((candidate) => candidate.launchAgent === agent)
  if (!tab) {
    return Promise.resolve(false)
  }
  const layout = state.terminalLayoutsByTabId[tab.id]
  const leafId = layout?.activeLeafId ?? collectLeafIds(layout?.root)[0]
  if (!leafId) {
    return Promise.resolve(false)
  }
  const ptyIds = state.ptyIdsByTabId[tab.id] ?? []
  if (
    tab.ptyId ||
    ptyIds.length > 0 ||
    Boolean(layout?.ptyIdsByLeafId?.[leafId]) ||
    Object.keys(layout?.ptyIdsByLeafId ?? {}).length > 0
  ) {
    return Promise.resolve(true)
  }
  // Registered synchronously right after seeding, before the pane mounts and asks for its PTY.
  const started = awaitAgentLaunchPaneStart(tab.id, leafId)
  return withTimeout(started, SEEDED_AGENT_SPAWN_TIMEOUT_MS, null).then((ptyId) => ptyId !== null)
}
