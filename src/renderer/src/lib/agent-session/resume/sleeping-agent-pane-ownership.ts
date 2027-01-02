import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import { getFirstTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { useAppStore } from '@/store/index'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { parseLegacyNumericPaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '#shared/workspace/lifecycle/workspace-sleep'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isPaneResumingInPlace, isPaneSpawnDeferred } from './pane-spawn-deferral-registry'
import { isStructuredAgentSyntheticSleepingRecord } from './structured-agent-synthetic-sleeping-record'

type AppStoreState = ReturnType<typeof useAppStore.getState>

function getLegacyPaneTabId(record: SleepingAgentSessionRecord): string | null {
  const legacy = parseLegacyNumericPaneKey(record.paneKey)
  if (!legacy || (record.tabId && record.tabId !== legacy.tabId)) {
    return null
  }
  return record.tabId ?? legacy.tabId
}

function getLegacyProviderSessionKeysForTab(
  state: AppStoreState,
  worktreeId: string,
  tabId: string
): Set<string> {
  const keys = new Set<string>()
  for (const record of sleepingAgentRecordIndex
    .entries(state.sleepingAgentSessionsByPaneKey, worktreeId)
    .map(([, record]) => record)) {
    if (record.worktreeId === worktreeId && getLegacyPaneTabId(record) === tabId) {
      keys.add(getProviderSessionClaimKey(record))
    }
  }
  return keys
}

function layoutContainsLeaf(
  node: TerminalPaneLayoutNode | null | undefined,
  leafId: string
): boolean {
  return Boolean(
    node &&
    (node.type === 'leaf'
      ? node.leafId === leafId
      : layoutContainsLeaf(node.first, leafId) || layoutContainsLeaf(node.second, leafId))
  )
}

function hasMatchingStablePaneLayout(
  tabId: string,
  leafId: string,
  terminalLayoutsByTabId: Record<string, TerminalLayoutSnapshot | undefined>
): boolean {
  // Hibernation clears live binding after exit; the preserved leaf still owns session cold restore.
  return layoutContainsLeaf(terminalLayoutsByTabId[tabId]?.root, leafId)
}

function hasRestorableStablePanePty(
  tab: TerminalTab,
  tabId: string,
  leafId: string,
  ptyIdsByTabId: Record<string, string[] | undefined>,
  terminalLayoutsByTabId: Record<string, TerminalLayoutSnapshot | undefined>
): boolean {
  const layout = terminalLayoutsByTabId[tabId]
  const hasLeafPty = Boolean(layout?.ptyIdsByLeafId?.[leafId])
  const isSingleLeafLayout = layout?.root?.type === 'leaf' && layout.root.leafId === leafId

  return Boolean(
    hasLeafPty || (isSingleLeafLayout && (tab.ptyId || (ptyIdsByTabId[tabId]?.length ?? 0) > 0))
  )
}

// A current live PTY owns even finished-turn sessions (e.g. background Pi); never fork on activation. Use runtime ptyIdsByTabId, not persisted layout bindings that survive sleep/restart stale.
export function stablePaneHasLivePty(
  tabId: string,
  leafId: string,
  ptyIdsByTabId: Record<string, string[]>,
  layout: TerminalLayoutSnapshot | undefined
): boolean {
  const livePtyIds = ptyIdsByTabId[tabId] ?? []
  if (livePtyIds.length === 0) {
    return false
  }
  const leafPtyId = layout?.ptyIdsByLeafId?.[leafId]
  if (leafPtyId) {
    return livePtyIds.includes(leafPtyId)
  }
  // Single-leaf tabs have no per-leaf binding; the tab's live PTY is this leaf's.
  return layout?.root?.type === 'leaf' && layout.root.leafId === leafId
}

function paneWillConnectOnActivation(
  worktreeId: string,
  tabId: string,
  state: AppStoreState
): boolean {
  if (state.activeWorktreeId !== worktreeId) {
    return false
  }
  // Keep-alive eventually mounts every restorable active-worktree pane, so hidden panes own resume too. Visibility gates fork sessions; web mirrors are excluded because they attach host PTYs instead of cold-restoring notes.
  return !isWebTerminalSurfaceTabId(tabId)
}

// Why: a record's worktreeId can be stale (e.g. agent-managed checkout); tab ids are global.
function findPreservedTabOwner(
  state: AppStoreState,
  worktreeIdHint: string,
  tabId: string
): { tab: TerminalTab; worktreeId: string } | null {
  const hinted = (state.tabsByWorktree[worktreeIdHint] ?? []).find(
    (candidate) => candidate.id === tabId
  )
  if (hinted) {
    return { tab: hinted, worktreeId: worktreeIdHint }
  }
  const worktreeId = getFirstTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
  const tab = worktreeId
    ? state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    : undefined
  return tab && worktreeId ? { tab, worktreeId } : null
}

function tabIsGone(state: AppStoreState, worktreeId: string, tabId: string): boolean {
  return (
    !findPreservedTabOwner(state, worktreeId, tabId) &&
    // Another window still shows this tab, and resumes its agent there.
    isTabOwnedByThisWindow(worktreeId, tabId, getExecutionHostIdForWorktree(state, worktreeId))
  )
}

/** Record and pane-key tab ids can drift apart, so every tab the record names must be gone. */
export function sleepingRecordTabIsGone(
  record: SleepingAgentSessionRecord,
  state: AppStoreState
): boolean {
  // A structured session's tab id is synthetic and never names a terminal tab.
  if (isStructuredAgentSyntheticSleepingRecord(record)) {
    return false
  }
  const tabIds = [
    record.tabId,
    parsePaneKey(record.paneKey)?.tabId ?? parseLegacyNumericPaneKey(record.paneKey)?.tabId
  ].filter((tabId) => tabId !== undefined)
  return tabIds.length > 0 && tabIds.every((tabId) => tabIsGone(state, record.worktreeId, tabId))
}

/** A workspace sleep's record whose tab is gone: main has no pane to resume it in, so the window reopens it in a fresh tab (#22657). */
export function isStrandedWorkspaceSleepRecord(
  record: SleepingAgentSessionRecord,
  state: AppStoreState,
  getWorktreeTabIds?: () => ReadonlySet<string>
): boolean {
  const tabId = record.tabId ?? parsePaneKey(record.paneKey)?.tabId
  return (
    isWorkspaceSleepRecord(record) &&
    tabId !== undefined &&
    !getWorktreeTabIds?.().has(tabId) &&
    tabIsGone(state, record.worktreeId, tabId)
  )
}

/** Disconnect clears the live map while remote processes survive; only a connected host's map is authoritative, including for sleep-killed PTYs with preserved IDs. */
function paneMayStillRunOnUnreachableSshHost(
  tab: TerminalTab,
  leafId: string,
  state: AppStoreState
): boolean {
  const layout = state.terminalLayoutsByTabId[tab.id]
  const isSingleLeafLayout = layout?.root?.type === 'leaf' && layout.root.leafId === leafId
  const leafPtyId = layout?.ptyIdsByLeafId?.[leafId] ?? (isSingleLeafLayout ? tab.ptyId : null)
  const sshPty = leafPtyId ? parseAppSshPtyId(leafPtyId) : null
  return (
    sshPty !== null && state.sshConnectionStates.get(sshPty.connectionId)?.status !== 'connected'
  )
}

/** A stable pane key names its leaf, so the pane owns the session while that leaf is in the layout and runs, holds or will resume it. */
function stablePaneOwnsRecord(
  record: SleepingAgentSessionRecord,
  stable: NonNullable<ReturnType<typeof parsePaneKey>>,
  state: AppStoreState,
  getWorktreeTabIds?: () => ReadonlySet<string>
): boolean {
  if (record.tabId && record.tabId !== stable.tabId) {
    return false
  }
  const { leafId } = stable
  const tabId = record.tabId ?? stable.tabId
  const finished = activationTreatsNoteAsFinished(record)
  if (finished && getWorktreeTabIds?.().has(tabId)) {
    return hasMatchingStablePaneLayout(tabId, leafId, state.terminalLayoutsByTabId)
  }
  const owner = findPreservedTabOwner(state, record.worktreeId, tabId)
  if (!owner || !hasMatchingStablePaneLayout(tabId, leafId, state.terminalLayoutsByTabId)) {
    return false
  }
  const { tab, worktreeId } = owner
  if (finished) {
    return true
  }
  // Deferred panes own resume without PTYs; launching elsewhere would put two --resume writers on one transcript.
  if (isPaneSpawnDeferred(record.paneKey)) {
    return true
  }
  // Current live PTYs own sessions regardless of activation reconnect ownership; never launch a duplicate.
  const layout = state.terminalLayoutsByTabId[tabId]
  if (stablePaneHasLivePty(tabId, leafId, state.ptyIdsByTabId, layout)) {
    return true
  }
  if (paneMayStillRunOnUnreachableSshHost(tab, leafId, state)) {
    return true
  }
  // In-place restart clears bindings; its active start still owns the session.
  if (isPaneResumingInPlace(record.paneKey)) {
    return true
  }
  // Scrollback-only leaves without PTY/session IDs can repaint but cannot cold-resume active sessions.
  return (
    hasRestorableStablePanePty(
      tab,
      tabId,
      leafId,
      state.ptyIdsByTabId,
      state.terminalLayoutsByTabId
    ) && paneWillConnectOnActivation(worktreeId, tabId, state)
  )
}

/** Legacy numeric keys lack leaf identity; a running agent needs tab wake evidence plus exactly one provider session, to avoid claiming the wrong split. */
function legacyPaneOwnsRecord(
  record: SleepingAgentSessionRecord,
  state: AppStoreState,
  getWorktreeTabIds?: () => ReadonlySet<string>
): boolean {
  const tabId = getLegacyPaneTabId(record)
  if (!tabId) {
    return false
  }
  const needsOnlyItsTab =
    activationTreatsNoteAsFinished(record) || isPaneSpawnDeferred(record.paneKey)
  if (needsOnlyItsTab && getWorktreeTabIds?.().has(tabId)) {
    return true
  }
  const tab = state.tabsByWorktree[record.worktreeId]?.find((candidate) => candidate.id === tabId)
  if (!tab) {
    return false
  }
  if (needsOnlyItsTab) {
    return true
  }
  const hasPty = Boolean(tab.ptyId) || (state.ptyIdsByTabId[tab.id]?.length ?? 0) > 0
  return (
    hasPty &&
    getLegacyProviderSessionKeysForTab(state, record.worktreeId, tabId).size === 1 &&
    paneWillConnectOnActivation(record.worktreeId, tabId, state)
  )
}

/** Whether a pane that is still in the layout owns this session, so nothing else may resume it. */
export function recordPaneIsOwnedByPreservedPane(
  record: SleepingAgentSessionRecord,
  state: AppStoreState,
  getWorktreeTabIds?: () => ReadonlySet<string>
): boolean {
  const stable = parsePaneKey(record.paneKey)
  return stable
    ? stablePaneOwnsRecord(record, stable, state, getWorktreeTabIds)
    : legacyPaneOwnsRecord(record, state, getWorktreeTabIds)
}
