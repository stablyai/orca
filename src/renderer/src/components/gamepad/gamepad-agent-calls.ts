import { useAppStore } from '@/store/index'
import { getNotificationWorkspaceLabels } from '@/attention/notification-workspace-labels'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { revealAgentPane } from '@/lib/workspace/activation/reveal-agent-pane'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getGamepadTerminal } from './gamepad-terminal-input'

let lastOpenedPaneKey: string | null = null

export function onScreenPaneKey(): string | null {
  const terminal = getGamepadTerminal()
  return terminal && makePaneKey(terminal.tabId, terminal.leafId)
}

export function workspaceName(workspaceId: string): string {
  const { repoLabel, worktreeLabel } = getNotificationWorkspaceLabels(
    useAppStore.getState(),
    workspaceId
  )
  return repoLabel && repoLabel !== worktreeLabel
    ? `${repoLabel} · ${worktreeLabel}`
    : worktreeLabel
}

/** Agents that need an answer, then finished ones nobody has looked at, each oldest first. */
function agentCalls(): string[] {
  const { agentStatusByPaneKey, unreadAgentCompletionPanes } = useAppStore.getState()
  const calls: { paneKey: string; asks: boolean; since: number }[] = []
  for (const [paneKey, { state, stateStartedAt }] of agentStatusByPaneKey.entries()) {
    const asks = state === 'blocked' || state === 'waiting'
    if (asks || unreadAgentCompletionPanes[paneKey]) {
      calls.push({ paneKey, asks, since: stateStartedAt })
    }
  }
  return calls
    .sort((a, b) => Number(b.asks) - Number(a.asks) || a.since - b.since)
    .map(({ paneKey }) => paneKey)
}

function revealCaller(paneKey: string): boolean {
  const state = useAppStore.getState()
  const pane = parsePaneKey(paneKey)
  const worktreeId =
    state.agentStatusByPaneKey.get(paneKey)?.worktreeId ??
    ownWorkspaceEntries(state.tabsByWorktree).find(([, tabs]) =>
      tabs.some((tab) => tab.id === pane?.tabId)
    )?.[0]
  return (
    pane !== null &&
    worktreeId !== undefined &&
    revealAgentPane({
      worktreeId,
      tabId: pane.tabId,
      leafId: pane.leafId,
      executionHostId: null
    })
  )
}

/** Each press goes one call further, so several agents can be answered in turn. False when nobody calls. */
export function openNextAgentCall(): boolean {
  const onScreen = onScreenPaneKey()
  const calls = agentCalls()
  const from = calls.indexOf(onScreen ?? lastOpenedPaneKey ?? '') + 1
  for (const paneKey of [...calls.slice(from), ...calls.slice(0, from)]) {
    if (paneKey !== onScreen && revealCaller(paneKey)) {
      lastOpenedPaneKey = paneKey
      return true
    }
  }
  return false
}
