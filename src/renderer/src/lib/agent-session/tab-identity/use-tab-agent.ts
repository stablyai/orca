import { useEffect, useRef, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreEntry } from '@/store/use-app-store-keys'
import { worktreeUsesRemoteConnection } from '@/store/terminals/tabs/creation/terminal-workspace-routing'
import { hasRemoteRuntimePtyForTab } from './tab-agent-remote-pty-selector'
import {
  selectLiveTabAgentPanes,
  selectCompletedTabAgentPanes,
  type TabAgentPane
} from './tab-agent-status-index'
import { resolveTabHookAgents, type TabHookAgents } from './tab-agent'
import {
  hasObservedTabAgentSignal,
  resolveLaunchedAgentExitEvidence,
  resolveTabAgentFromSignals
} from '../../../../../shared/agent-status/identity/tab-agent-from-signals'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import { appStoreActions } from '@/store/actions'
import {
  foregroundProcessAgent,
  reattachLaunchRecordAgent
} from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

/** A status write for another tab keeps both lists and our focused entry. */
function createTabHookAgentResolver(): (
  s: Pick<AppState, 'agentStatusByPaneKey' | 'terminalLayoutsByTabId'>,
  tabId: string
) => TabHookAgents {
  let last: {
    tabId: string
    active: string | null
    live: readonly TabAgentPane[]
    completed: readonly TabAgentPane[]
    entry: AgentStatusEntry | undefined
    agents: TabHookAgents
  } | null = null
  return (s, tabId) => {
    const statuses = s.agentStatusByPaneKey
    const layout = s.terminalLayoutsByTabId[tabId]
    const active = layout?.activeLeafId ?? null
    const live = selectLiveTabAgentPanes(statuses, tabId)
    const completed = selectCompletedTabAgentPanes(statuses, tabId)
    if (
      last &&
      last.tabId === tabId &&
      last.active === active &&
      last.live === live &&
      last.completed === completed &&
      (!last.agents.focusedPaneKey || statuses.get(last.agents.focusedPaneKey) === last.entry)
    ) {
      return last.agents
    }
    const agents = resolveTabHookAgents(statuses, layout, tabId)
    const entry = agents.focusedPaneKey ? statuses.get(agents.focusedPaneKey) : undefined
    last = { tabId, active, live, completed, entry, agents }
    return agents
  }
}

export function useTabAgent(tab: TerminalTab): TerminalAgent | null {
  return useTabAgentIdentity(tab).agent
}

/** Resolve pane identity, separate from activity, without foreground probes: live focused hook → process (normalized to owner group) → reuse/hookless title → completed focused identity → sleeping session → launch → reattach launch record → sibling fallback. Native OpenCode titles cannot displace durable ownership; local OSC 133;D suppresses exited idle identity. */
export function useTabAgentIdentity(tab: TerminalTab) {
  const [resolveHookAgents] = useState(createTabHookAgentResolver)
  const {
    focusedPaneKey,
    focused: focusedHookAgent,
    sibling: siblingHookAgent,
    focusedCompleted: focusedCompletedHookAgent,
    siblingCompleted: siblingCompletedHookAgent
  } = useAppStoreFields(
    ['agentStatusByPaneKey', 'terminalLayoutsByTabId'],
    useShallow((state) => resolveHookAgents(state, tab.id))
  )
  const hasCompletedHook = focusedCompletedHookAgent !== null
  const clearTabLaunchAgent = appStoreActions.clearTabLaunchAgent
  const focusedLeafId = focusedPaneKey ? parsePaneKey(focusedPaneKey)?.leafId : undefined
  // A split pane's own copy outlives the tab's launch, so its exit counts too.
  const hasLaunch = Boolean(
    tab.launchAgent || (focusedLeafId && tab.launchAgentCopiesByLeafId?.[focusedLeafId])
  )
  const { ptyId, focusedPtyId, completedHookScopeKnown, hasRemoteRuntimePty } = useAppStoreFields(
    ['terminalLayoutsByTabId', 'ptyIdsByTabId'],
    useShallow((state) => {
      const layout = state.terminalLayoutsByTabId[tab.id]
      const active = layout?.activeLeafId
      const leafPty = active ? layout?.ptyIdsByLeafId?.[active] : undefined
      const ids = state.ptyIdsByTabId[tab.id]
      const ptyId = leafPty || (ids?.length === 1 ? ids[0]! : null)
      return {
        ptyId,
        // A focused split still waiting for a handle cannot borrow its sibling's logo.
        focusedPtyId: active ? (leafPty ?? null) : ptyId,
        // Without a focused leaf, only single-pane completions can signal exit.
        completedHookScopeKnown: focusedPaneKey !== null || (ids?.length ?? 0) <= 1,
        hasRemoteRuntimePty: hasRemoteRuntimePtyForTab(ids, layout?.ptyIdsByLeafId)
      }
    })
  )
  const { processAgent, reattachLaunchAgent, processShellForeground } = useAppStoreEntry(
    'paneForegroundAgentByPaneKey',
    focusedPaneKey,
    useShallow((entry) => ({
      processAgent: foregroundProcessAgent(entry),
      reattachLaunchAgent: reattachLaunchRecordAgent(entry),
      processShellForeground: Boolean(entry?.shellForeground)
    }))
  )
  // Why: a hibernated pane's session record is the freshest identity once PTY, hook, and process signals are all gone.
  const sleepingSessionAgent = useAppStoreEntry(
    'sleepingAgentSessionsByPaneKey',
    focusedPaneKey,
    (entry) => entry?.agent ?? null
  )

  const isRemoteWorktree = useAppStoreFields(
    ['folderWorkspaces', 'projectGroups', 'repos', 'worktreesByRepo'],
    (s) => worktreeUsesRemoteConnection(s, tab.worktreeId)
  )
  const isRemoteLike = isRemoteWorktree || hasRemoteRuntimePty

  const [hasObservedAgentSignal, setHasObservedAgentSignal] = useState(false)
  const hasObservedAgentSignalRef = useRef(false)
  const signalGenerationRef = useRef<string | null>(null)
  const completedHookEvidence = hasCompletedHook && completedHookScopeKnown

  useEffect(() => {
    // Why: reset+re-seed in one effect so a respawn drops the stale-generation signal yet re-observes a still-live hook, not left stuck false.
    const generation = `${ptyId ?? ''}|${String(isRemoteLike)}`
    if (signalGenerationRef.current !== generation) {
      signalGenerationRef.current = generation
      hasObservedAgentSignalRef.current = false
      setHasObservedAgentSignal(false)
    }
    // Ref-gate already-observed signals: title frames rerun this effect, and redundant dispatches add SortableTab commits implicated in #185 (react-update-depth-attribution.ts).
    if (
      !hasObservedAgentSignalRef.current &&
      hasObservedTabAgentSignal({
        title: tab.title,
        launchAgent: tab.launchAgent,
        hookAgent: focusedHookAgent,
        siblingHookAgent,
        hasCompletedHook: completedHookEvidence,
        processAgent
      })
    ) {
      hasObservedAgentSignalRef.current = true
      setHasObservedAgentSignal(true)
    }
  }, [
    ptyId,
    isRemoteLike,
    focusedHookAgent,
    completedHookEvidence,
    processAgent,
    siblingHookAgent,
    tab.launchAgent,
    tab.title
  ])

  useEffect(() => {
    if (!hasLaunch) {
      return
    }
    // Why: AND ref with state — the ref is generation-safe this commit while state can lag one render behind a respawn.
    const launchedAgentExited = resolveLaunchedAgentExitEvidence({
      title: tab.title,
      defaultTitle: tab.defaultTitle,
      isRemote: isRemoteLike,
      hasObservedAgentSignal: hasObservedAgentSignal && hasObservedAgentSignalRef.current,
      hookAgent: focusedHookAgent,
      siblingHookAgent,
      hasCompletedHook: completedHookEvidence,
      processAgent,
      processShellForeground
    })
    if (launchedAgentExited) {
      clearTabLaunchAgent(tab.id, focusedLeafId)
    }
  }, [
    clearTabLaunchAgent,
    completedHookEvidence,
    focusedHookAgent,
    focusedLeafId,
    hasLaunch,
    siblingHookAgent,
    hasObservedAgentSignal,
    isRemoteLike,
    processAgent,
    processShellForeground,
    tab.defaultTitle,
    tab.id,
    tab.launchAgent,
    tab.title
  ])

  const agent = resolveTabAgentFromSignals({
    hasObservedAgentSignal,
    isRemote: isRemoteLike,
    title: tab.title,
    defaultTitle: tab.defaultTitle,
    hookAgent: focusedHookAgent,
    siblingHookAgent,
    focusedCompletedHookAgent,
    siblingCompletedHookAgent,
    processAgent,
    reattachLaunchAgent,
    processShellForeground,
    sleepingSessionAgent,
    launchAgent: tab.launchAgent
  })
  return { agent, focusedPaneKey, processShellForeground, ptyId: focusedPtyId }
}
