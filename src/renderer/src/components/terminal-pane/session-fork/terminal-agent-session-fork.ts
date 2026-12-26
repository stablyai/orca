import { buildAgentSessionForkPrompt } from '../../../../../shared/agent-session/conversation-context/agent-session-fork-context'
import { readTerminalContextText } from '@/lib/agent-session/context/terminal-context-text'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { copyForkContext } from './terminal-agent-session-fork-launch'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

type ForkAgentSessionFromPaneArgs = {
  pane: ManagedPane
  tabId: string
  worktreeId: string
  groupId: string | null
}

export type PreparedAgentSessionFork = {
  prompt: string | null
  paneKey: string
  agent: TuiAgent | null
  worktreeId: string
  focusSource: () => void
}

export function prepareAgentSessionForkFromPane({
  pane,
  tabId,
  worktreeId
}: ForkAgentSessionFromPaneArgs): PreparedAgentSessionFork | null {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const state = useAppStore.getState()
  const sourceAgent = state.agentStatusByPaneKey.get(paneKey)?.agentType
  const tabAgent = state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.launchAgent
  const agent = isTuiAgent(sourceAgent) ? sourceAgent : (tabAgent ?? null)
  // This forks context, not the process; xterm capture works for both local and SSH panes.
  const prompt = buildAgentSessionForkPrompt({
    capturedText: readTerminalContextText(pane.terminal),
    sourceLabel: paneKey,
    agentLabel: agent
  })

  return {
    prompt,
    paneKey,
    agent,
    worktreeId,
    focusSource: () => pane.terminal.focus()
  }
}

export async function copyAgentSessionForkContext(
  fork: PreparedAgentSessionFork
): Promise<boolean> {
  return fork.prompt ? copyForkContext(fork.prompt, fork.focusSource) : false
}
