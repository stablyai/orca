import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { getResourceExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  isLocalNativeWindowsConpty,
  resolveWindowsShellOverride
} from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  isAgentHookConsentTarget,
  type AgentHookConsentTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

type Keyed = Parameters<typeof readRecordChanges>[0]

function consentTarget(agent: string | null | undefined): AgentHookConsentTarget | null {
  const target = agent === 'claude-agent-teams' ? 'claude' : agent
  return isAgentHookConsentTarget(target) ? target : null
}

// Why: this computer's answer covers only panes it runs itself, not SSH, runtime-host or WSL panes.
function isLocalPane(state: AppState, worktreeId: string, tab: TerminalTab): boolean {
  const executionHostId = getResourceExecutionHostIdForWorktree(state, worktreeId)
  if (executionHostId !== LOCAL_EXECUTION_HOST_ID || getConnectionIdFromState(state, worktreeId)) {
    return false
  }
  return (
    !navigator.userAgent.includes('Windows') ||
    isLocalNativeWindowsConpty({
      userAgent: navigator.userAgent,
      connectionId: null,
      cwd: findWorktreeById(state, worktreeId)?.path,
      shellOverride: resolveWindowsShellOverride(
        tab.shellOverride,
        state.settings?.terminalWindowsShell
      ),
      executionHostId
    })
  )
}

function changedKeys(next: Keyed, previous: Keyed | undefined): Iterable<string> {
  const changes = previous ? readRecordChanges(next, previous) : undefined
  if (changes === null) {
    return []
  }
  return changes?.kind === 'addressed' ? changes.keys : Object.keys(next)
}

function paneTab(state: AppState, paneKey: string): [string, TerminalTab] | null {
  const separator = paneKey.indexOf(':')
  const tabId = separator === -1 ? paneKey : paneKey.slice(0, separator)
  const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
  const tab = worktreeId
    ? state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    : undefined
  return worktreeId && tab ? [worktreeId, tab] : null
}

/** Each local consent agent seen in an Orca tab, a typed-in pane or a split-pane launch since `previous`. */
function* arrivals(state: AppState, previous?: AppState): Generator<AgentHookConsentTarget> {
  for (const worktreeId of changedKeys(state.tabsByWorktree, previous?.tabsByWorktree)) {
    for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
      const agent = consentTarget(tab.launchAgent)
      if (agent && isLocalPane(state, worktreeId, tab)) {
        yield agent
      }
    }
  }
  // Why rescan panes on any tab change: a pane can land before the tab that owns it.
  const tabsChanged = previous && state.tabsByWorktree !== previous.tabsByWorktree
  const panes: [
    Record<string, unknown>,
    Keyed | undefined,
    (key: string) => AgentHookConsentTarget | null
  ][] = [
    [
      state.paneForegroundAgentByPaneKey,
      tabsChanged ? undefined : previous?.paneForegroundAgentByPaneKey,
      (key) => consentTarget(state.paneForegroundAgentByPaneKey[key]?.agent)
    ],
    [
      state.agentLaunchConfigByPaneKey,
      tabsChanged ? undefined : previous?.agentLaunchConfigByPaneKey,
      (key) => consentTarget(state.agentLaunchConfigByPaneKey[key]?.identity.agentType)
    ]
  ]
  for (const [record, before, agentOf] of panes) {
    for (const paneKey of changedKeys(record, before)) {
      const agent = agentOf(paneKey)
      const owner = agent ? paneTab(state, paneKey) : null
      if (agent && owner && isLocalPane(state, owner[0], owner[1])) {
        yield agent
      }
    }
  }
}

/** Reports each local consent agent once per run while `isWanted` holds for it. Returns the unsubscribe. */
export function watchAgentHookConsentArrivals(
  isWanted: (agent: AgentHookConsentTarget) => boolean,
  onArrive: (agent: AgentHookConsentTarget) => void
): () => void {
  const report = (state: AppState, previous?: AppState): void => {
    for (const agent of arrivals(state, previous)) {
      if (isWanted(agent)) {
        onArrive(agent)
      }
    }
  }
  report(useAppStore.getState())
  // Why a filtered subscription: a selector would rescan every tab on each store write.
  return useAppStore.subscribe((state, previous) => {
    if (
      state.tabsByWorktree !== previous.tabsByWorktree ||
      state.paneForegroundAgentByPaneKey !== previous.paneForegroundAgentByPaneKey ||
      state.agentLaunchConfigByPaneKey !== previous.agentLaunchConfigByPaneKey
    ) {
      report(state, previous)
    }
  })
}
