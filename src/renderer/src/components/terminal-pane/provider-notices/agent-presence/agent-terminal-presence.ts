import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { RecordChanges } from '@/store/record-transitions/keyed-record-transitions'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'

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
function hasLaunchedTab(state: AppState, agent: NoticeAgent, previous?: AppState): boolean {
  const changes = previous ? readRecordChanges(state.tabsByWorktree, previous.tabsByWorktree) : null
  if (previous && !changes) {
    return false
  }
  if (changes?.kind === 'addressed') {
    return [...changes.keys].some((worktreeId) =>
      launchedIn(state.tabsByWorktree[worktreeId], agent)
    )
  }
  return Object.values(state.tabsByWorktree).some((tabs) => launchedIn(tabs, agent))
}

// Why three sources: Orca-launched tabs, hook-reported agents (SSH too), and an agent typed in a local pane.
function hasAgentTerminal(state: AppState, agent: NoticeAgent, previous?: AppState): boolean {
  return (
    hasLaunchedTab(state, agent, previous) ||
    // Why the terminal-tab check: native chat (agent-session) tabs project status entries too,
    // but they run no CLI in a terminal, so they must not trigger terminal-only notices.
    Array.from(state.agentStatusByPaneKey.entries()).some(
      ([paneKey, entry]) => entry.agentType === agent && isTerminalTab(state, paneKeyTabId(paneKey))
    ) ||
    Object.values(state.paneForegroundAgentByPaneKey).some((entry) => entry.agent === agent)
  )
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
  // Why a filtered subscription: a selector would rescan every tab on each store write.
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (didSourcesChange(state, previous) && hasAgentTerminal(state, agent, previous)) {
      unsubscribe()
      onAppear()
    }
  })
  return unsubscribe
}

/** Changed keys since the last read (`null`: read the whole source); only keys that still exist. */
type ArrivalDirt = {
  worktrees: Set<string> | null
  foregroundPanes: Set<string> | null
  statusRows: Set<string> | null
}

function everything(): ArrivalDirt {
  return { worktrees: null, foregroundPanes: null, statusRows: null }
}

function nothing(): ArrivalDirt {
  return { worktrees: new Set(), foregroundPanes: new Set(), statusRows: new Set() }
}

function hasDirt(dirt: ArrivalDirt): boolean {
  return [dirt.worktrees, dirt.foregroundPanes, dirt.statusRows].some(
    (keys) => keys === null || keys.size > 0
  )
}

/** Adds keys that still exist and drops ones that are gone; unknown changes read the whole source. */
function noteKeys(
  target: Set<string> | null,
  keys: Iterable<string> | null,
  exists: (key: string) => boolean
): Set<string> | null {
  if (target === null || keys === null) {
    return null
  }
  for (const key of keys) {
    if (exists(key)) {
      target.add(key)
    } else {
      target.delete(key)
    }
  }
  return target
}

function changedRecordKeys(changes: RecordChanges | null): Iterable<string> | null {
  if (changes === null) {
    return []
  }
  return changes.kind === 'addressed' ? changes.keys : null
}

/** Whether a write touched a source an arrival can show up in; per-hook status updates don't. */
function sourcesMayHoldArrival(state: AppState, previous: AppState): boolean {
  return (
    state.tabsByWorktree !== previous.tabsByWorktree ||
    state.paneForegroundAgentByPaneKey !== previous.paneForegroundAgentByPaneKey ||
    state.agentStatusByPaneKey.size !== previous.agentStatusByPaneKey.size
  )
}

/** Records one write's changed keys: work grows with what changed, never with every pane. */
function noteArrivalDirt(dirt: ArrivalDirt, state: AppState, previous: AppState): void {
  if (state.tabsByWorktree !== previous.tabsByWorktree) {
    dirt.worktrees = noteKeys(
      dirt.worktrees,
      changedRecordKeys(readRecordChanges(state.tabsByWorktree, previous.tabsByWorktree)),
      (key) => state.tabsByWorktree[key] !== undefined
    )
  }
  if (state.paneForegroundAgentByPaneKey !== previous.paneForegroundAgentByPaneKey) {
    dirt.foregroundPanes = noteKeys(
      dirt.foregroundPanes,
      changedRecordKeys(
        readRecordChanges(state.paneForegroundAgentByPaneKey, previous.paneForegroundAgentByPaneKey)
      ),
      (key) => state.paneForegroundAgentByPaneKey[key] !== undefined
    )
  }
  // Why size only: per-hook status updates rewrite rows in place; a new agent pane adds a row.
  if (state.agentStatusByPaneKey.size !== previous.agentStatusByPaneKey.size) {
    // The store's change feed names this write's keys (null while it can't, e.g. a full resync).
    // A swapped projection (e.g. hydration) has no keys for this write: read every row once.
    const sameFeed =
      state.agentStatusByPaneKey.projection === previous.agentStatusByPaneKey.projection
    dirt.statusRows = noteKeys(
      dirt.statusRows,
      sameFeed ? state.agentStatusByPaneKey.projection.pendingChangedKeys() : null,
      (key) => state.agentStatusByPaneKey.has(key)
    )
  }
}

/** Wanted agent ids running in a terminal of an accepted workspace, read only where `dirt` says. */
function collectAgentTerminalIds(
  state: AppState,
  wanted: ReadonlySet<string>,
  acceptWorktree: (state: AppState, worktreeId: string) => boolean,
  dirt: ArrivalDirt
): Set<string> {
  const agents = new Set<string>()
  const acceptPane = (paneKey: string): boolean => {
    const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, paneKeyTabId(paneKey))
    return worktreeId !== null && acceptWorktree(state, worktreeId)
  }
  for (const worktreeId of dirt.worktrees ?? Object.keys(state.tabsByWorktree)) {
    for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
      if (tab.launchAgent && wanted.has(tab.launchAgent) && acceptWorktree(state, worktreeId)) {
        agents.add(tab.launchAgent)
      }
    }
  }
  // A pane key only counts when it belongs to a terminal tab; native chat tabs run no CLI.
  const statusAgent = (paneKey: string, agentType: string | undefined): void => {
    if (agentType && wanted.has(agentType) && acceptPane(paneKey)) {
      agents.add(agentType)
    }
  }
  if (dirt.statusRows === null) {
    for (const [paneKey, entry] of state.agentStatusByPaneKey.entries()) {
      statusAgent(paneKey, entry.agentType)
    }
  } else {
    for (const paneKey of dirt.statusRows) {
      statusAgent(paneKey, state.agentStatusByPaneKey.get(paneKey)?.agentType)
    }
  }
  for (const paneKey of dirt.foregroundPanes ?? Object.keys(state.paneForegroundAgentByPaneKey)) {
    const agent = state.paneForegroundAgentByPaneKey[paneKey]?.agent
    if (agent && wanted.has(agent) && acceptPane(paneKey)) {
      agents.add(agent)
    }
  }
  return agents
}

// Why coalesced: tab and pane writes can arrive in bursts; one read per window is enough for a card.
const ARRIVAL_SCAN_MS = 1000

/**
 * Calls `onAppear` once per wanted agent, on its first terminal: one full read per newly wanted agent,
 * then only changed keys, nothing while hidden. Unsubscribes and calls `onIdle` once nothing is pending.
 */
export function watchAgentTerminalArrivals(
  onAppear: (agent: string) => void,
  wanted: () => ReadonlySet<string>,
  acceptWorktree: (state: AppState, worktreeId: string) => boolean = () => true,
  onIdle: () => void = () => {}
): () => void {
  const seen = new Set<string>()
  // Agents already read for in full; a newly wanted agent needs one full read of its own.
  const fullyRead = new Set<string>()
  let dirt = everything()
  let recheck = false // wanted agents may have changed since the last read
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let unsubscribe = (): void => {}
  let stopVisibility = (): void => {}
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    unsubscribe()
    stopVisibility()
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const pendingAgents = (): Set<string> =>
    new Set([...wanted()].filter((agent) => !seen.has(agent)))
  const report = (): void => {
    timer = null
    // Hidden: keep the (live-key bounded) changes and read them once the window shows again.
    if (stopped || !getWindowParkVisible()) {
      return
    }
    recheck = false
    let pending = pendingAgents()
    if (pending.size > 0) {
      const scope = [...pending].some((agent) => !fullyRead.has(agent)) ? everything() : dirt
      dirt = nothing()
      pending.forEach((agent) => fullyRead.add(agent))
      for (const agent of collectAgentTerminalIds(
        useAppStore.getState(),
        pending,
        acceptWorktree,
        scope
      )) {
        seen.add(agent)
        onAppear(agent)
      }
      pending = pendingAgents()
    }
    if (pending.size === 0) {
      stop()
      onIdle()
    }
  }
  const arm = (): void => {
    if (!stopped && timer === null && getWindowParkVisible()) {
      timer = setTimeout(report, ARRIVAL_SCAN_MS)
    }
  }
  unsubscribe = useAppStore.subscribe((state, previous) => {
    const wantedMayChange =
      state.localDetectedAgentIdsByContext !== previous.localDetectedAgentIdsByContext ||
      state.settings !== previous.settings
    const sources = sourcesMayHoldArrival(state, previous)
    if (sources) {
      noteArrivalDirt(dirt, state, previous)
    }
    recheck ||= wantedMayChange
    if ((sources && hasDirt(dirt)) || wantedMayChange) {
      arm()
    }
  })
  stopVisibility = subscribeWindowParkVisibility(() => {
    if (getWindowParkVisible() && (recheck || hasDirt(dirt))) {
      arm()
    }
  })
  report()
  return stop
}
