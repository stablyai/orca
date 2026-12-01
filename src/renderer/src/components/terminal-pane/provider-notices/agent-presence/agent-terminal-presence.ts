import { useAppStore } from '@/store/index'
import { paneForegroundAgentStoreFor } from '@/store/keyed-subscriptions/pane-foreground-agent-store'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'

type NoticeAgent = 'codex' | 'claude'

function paneKeyTabId(paneKey: string): string {
  const separator = paneKey.indexOf(':')
  return separator === -1 ? paneKey : paneKey.slice(0, separator)
}

function isTerminalTab(state: AppState, tabId: string): boolean {
  return getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId) !== null
}

function launchedIn(tabs: readonly TerminalTab[] | undefined, agent: NoticeAgent): boolean {
  return tabs?.some((tab) => tab.launchAgent === agent) ?? false
}

// Why: the watcher saw no launched tab in `previous`, so only buckets replaced since can hold one.
function hasLaunchedTab(
  state: AppState,
  agent: NoticeAgent,
  tabChanges: ReturnType<typeof readRecordChanges> | undefined
): boolean {
  if (tabChanges === null) {
    return false
  }
  if (tabChanges?.kind === 'addressed') {
    for (const worktreeId of tabChanges.keys) {
      if (launchedIn(state.tabsByWorktree[worktreeId], agent)) {
        return true
      }
    }
    return false
  }
  for (const worktreeId in state.tabsByWorktree) {
    if (
      Object.hasOwn(state.tabsByWorktree, worktreeId) &&
      launchedIn(state.tabsByWorktree[worktreeId], agent)
    ) {
      return true
    }
  }
  return false
}

// A pre-existing status entry can only become a terminal match when `tabsByWorktree` gains a new tab id.
function hasNewTerminalTabId(
  state: AppState,
  previous: AppState,
  tabChanges: ReturnType<typeof readRecordChanges>
): boolean {
  if (!tabChanges) {
    return false
  }
  if (tabChanges.kind !== 'addressed') {
    return true
  }
  for (const worktreeId of tabChanges.keys) {
    for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
      if (getTerminalTabOwnerWorktreeId(previous.tabsByWorktree, tab.id) === null) {
        return true
      }
    }
  }
  return false
}

function hasLiveAgentStatusTerminal(state: AppState, agent: NoticeAgent): boolean {
  // Why the terminal-tab check: native chat (agent-session) tabs project status entries too,
  // but they run no CLI in a terminal, so they must not trigger terminal-only notices.
  for (const [paneKey, entry] of state.agentStatusByPaneKey.entries()) {
    if (entry.agentType === agent && isTerminalTab(state, paneKeyTabId(paneKey))) {
      return true
    }
  }
  return false
}

function hasForegroundAgentTerminal(
  state: AppState,
  agent: NoticeAgent,
  previous?: AppState
): boolean {
  const changes = previous
    ? readRecordChanges(state.paneForegroundAgentByPaneKey, previous.paneForegroundAgentByPaneKey)
    : undefined
  if (changes === null) {
    return false
  }
  if (changes?.kind === 'addressed') {
    for (const paneKey of changes.keys) {
      if (state.paneForegroundAgentByPaneKey[paneKey]?.agent === agent) {
        return true
      }
    }
    return false
  }
  for (const key in state.paneForegroundAgentByPaneKey) {
    if (
      Object.hasOwn(state.paneForegroundAgentByPaneKey, key) &&
      state.paneForegroundAgentByPaneKey[key]?.agent === agent
    ) {
      return true
    }
  }
  return false
}

// Why three sources: Orca-launched tabs, hook-reported agents (SSH too), and an agent typed in a local pane.
function hasAgentTerminal(state: AppState, agent: NoticeAgent, previous?: AppState): boolean {
  const tabChanges = previous
    ? readRecordChanges(state.tabsByWorktree, previous.tabsByWorktree)
    : undefined
  if (hasLaunchedTab(state, agent, tabChanges)) {
    return true
  }
  if (
    (!previous ||
      state.agentStatusByPaneKey !== previous.agentStatusByPaneKey ||
      hasNewTerminalTabId(state, previous, tabChanges ?? null)) &&
    hasLiveAgentStatusTerminal(state, agent)
  ) {
    return true
  }
  return hasForegroundAgentTerminal(state, agent, previous)
}

function didSourcesChange(state: AppState, previous: AppState): boolean {
  return (
    state.tabsByWorktree !== previous.tabsByWorktree ||
    state.agentStatusByPaneKey !== previous.agentStatusByPaneKey ||
    state.paneForegroundAgentByPaneKey !== previous.paneForegroundAgentByPaneKey
  )
}

/** Calls `onAppear` once, as soon as a terminal running `agent` exists. Returns the unsubscribe. */
export function whenAgentTerminalAppears(agent: NoticeAgent, onAppear: () => void): () => void {
  if (hasAgentTerminal(useAppStore.getState(), agent)) {
    onAppear()
    return () => {}
  }
  let active = true
  let unsubscribeStore: (() => void) | null = null
  let unsubscribeForeground: (() => void) | null = null
  const stop = (): void => {
    if (!active) {
      return
    }
    active = false
    unsubscribeStore?.()
    unsubscribeForeground?.()
  }
  // Why a filtered subscription: a selector would rescan every tab on each store write.
  unsubscribeStore = useAppStore.subscribe((state, previous) => {
    if (active && didSourcesChange(state, previous) && hasAgentTerminal(state, agent, previous)) {
      stop()
      onAppear()
    }
  })
  const foregroundStore = paneForegroundAgentStoreFor(useAppStore)
  unsubscribeForeground = foregroundStore.entries.subscribeAny((changedKeys, source) => {
    if (!active || source !== 'live') {
      return
    }
    const baseline = useAppStore.getState().paneForegroundAgentByPaneKey
    if (changedKeys === null) {
      if (hasAgentTerminal(useAppStore.getState(), agent)) {
        stop()
        onAppear()
      }
      return
    }
    for (const paneKey of changedKeys) {
      if (foregroundStore.read(baseline, paneKey)?.agent === agent) {
        stop()
        onAppear()
        return
      }
    }
  })
  return stop
}
