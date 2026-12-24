import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { dedupeTabOrder } from '../../../../shared/workspace-layout/tab-groups/tab-order'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { readHomeBotLookup } from '@/components/bots/bot-home-tab-order'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  findBotHomeTab,
  withBotHomeFirstTabIds,
  type HomeBotLookup
} from '@/components/tab-bar/model/pinned-home-tab'
import { hiddenTabFolderTabs } from '@/components/tab-bar/folders/tab-folder-hidden-tabs'

type TabNumberShortcutState = Pick<
  AppState,
  | 'activeGroupIdByWorktree'
  | 'activeView'
  | 'activeWorktreeId'
  | 'groupsByWorktree'
  | 'repos'
  | 'settings'
  | 'unifiedTabsByWorktree'
  | 'worktreesByRepo'
>

export function resolveTabNumberShortcutTarget(
  state: TabNumberShortcutState,
  index: number,
  /** Defaults to the bot catalog, as the tab bar reads it. */
  homeBotFor?: HomeBotLookup | null,
  /** The workspace holding keyboard focus; defaults to the active one while it is shown. */
  worktreeId = state.activeView === 'terminal' ? state.activeWorktreeId : null
): Tab | null {
  if (worktreeId === null || index < 0) {
    return null
  }

  const groupId = state.activeGroupIdByWorktree[worktreeId]
  const group =
    state.groupsByWorktree[worktreeId]?.find((candidate) => candidate.id === groupId) ??
    state.groupsByWorktree[worktreeId]?.[0] ??
    null
  if (!group) {
    return null
  }

  const groupTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.groupId === group.id
  )
  const tabById = new Map(groupTabs.map((tab) => [tab.id, tab]))
  // Match TabBar reconciliation: stored order is authoritative, but append mounted tabs missing during hydration/drag races.
  const storedIds = dedupeTabOrder([
    ...group.tabOrder.filter((tabId) => tabById.has(tabId)),
    ...groupTabs.map((tab) => tab.id)
  ])
  // The tab bar pins a bot's Home first wherever the stored order holds it; digits match what it shows.
  // Digits count the tabs the strip shows, not those in a collapsed folder.
  const hidden = hiddenTabFolderTabs(state, worktreeId, group.id)
  const homeLookup = homeBotFor === undefined ? readHomeBotLookup(worktreeId) : homeBotFor
  const homeTabId = homeLookup && findBotHomeTab(groupTabs, homeLookup)?.id
  const orderedIds = withBotHomeFirstTabIds(storedIds, groupTabs, homeLookup, tabById).filter(
    (tabId) => tabId === homeTabId || !hidden.has(tabId)
  )

  return tabById.get(orderedIds[index] ?? '') ?? null
}

export function activateTabNumberShortcut(index: number, workspaceId?: string): boolean {
  const store = useAppStore.getState()
  const target = resolveTabNumberShortcutTarget(store, index, undefined, workspaceId)
  if (!target) {
    return false
  }

  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  const worktreeId = target.worktreeId
  const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(store, worktreeId)
  store.focusGroup(worktreeId, target.groupId)
  selectTabNumberTarget(store, target, worktreeId, runtimeEnvironmentId)
  // Setters activate their own tab; activate here only a target a setter could not find.
  const group = useAppStore
    .getState()
    .groupsByWorktree[worktreeId]?.find((candidate) => candidate.id === target.groupId)
  if (group?.activeTabId !== target.id) {
    useAppStore.getState().activateTab(target.id, { worktreeId })
  }
  return true
}

// setActiveFile activates only these in the focused group.
const FILE_SETTER_CONTENT_TYPES: ReadonlySet<Tab['contentType']> = new Set([
  'editor',
  'diff',
  'conflict-review'
])

function selectTabNumberTarget(
  store: ReturnType<typeof useAppStore.getState>,
  target: Tab,
  worktreeId: string,
  runtimeEnvironmentId: string | null
): void {
  if (target.contentType === 'terminal') {
    // Why: a tab-wide focus or host activation picks the first split pane.
    const activeLeafId = store.terminalLayoutsByTabId[target.entityId]?.activeLeafId ?? null
    if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
      void activateWebRuntimeSessionTab({
        worktreeId,
        tabId: target.entityId,
        environmentId: runtimeEnvironmentId,
        leafId: activeLeafId
      })
    }
    store.setActiveTab(target.entityId)
    store.setActiveTabType('terminal', worktreeId)
    focusTerminalTabSurface(target.entityId, activeLeafId)
    return
  }

  if (target.contentType === 'browser') {
    if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
      void activateWebRuntimeSessionTab({
        worktreeId,
        tabId: target.id,
        environmentId: runtimeEnvironmentId
      })
    }
    store.setActiveBrowserTab(target.entityId, worktreeId)
    store.setActiveTabType('browser', worktreeId)
    return
  }

  if (target.contentType === 'room') {
    store.activateTab(target.id, { worktreeId })
    store.setActiveTabType('agent-session', worktreeId)
    return
  }

  if (target.contentType === 'simulator') {
    store.activateTab(target.id, { worktreeId })
    store.setActiveTab(target.id)
    store.setActiveTabType('simulator', worktreeId)
    return
  }

  if (target.contentType === 'agent-session') {
    activateStructuredAgentSessionTab({ worktreeId, tabId: target.id })
    return
  }

  if (!FILE_SETTER_CONTENT_TYPES.has(target.contentType)) {
    store.activateTab(target.id, { worktreeId })
  }
  store.setActiveFile(target.entityId, worktreeId)
  store.setActiveTabType('editor', worktreeId)
}
