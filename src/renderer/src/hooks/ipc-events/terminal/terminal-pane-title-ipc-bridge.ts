import { SET_TERMINAL_PANE_TITLE_EVENT } from '@/constants/terminal'
import type { SetTerminalPaneTitleDetail } from '@/constants/terminal'
import '../../../components/terminal-pane/layout/terminal-layout-leaf-traversal'
import {
  collectLayoutLeafIdsInOrder,
  resolveRootlessTerminalLayoutLeafId
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { chatWorkspaceByTabId as findTerminalTabWorktreeId } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { useAppStore } from '../../../store/index'
import { getTerminalTabOwnerWorktreeIds } from '../../../store/terminals/ownership/terminal-tab-owner-index'
import { findRenamableUnifiedTab } from '../../../store/terminals/tabs/presentation/renamable-unified-tab'
import { isTerminalLeafId } from '../../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type {
  TerminalPaneTitleReply,
  TerminalPaneTitleRequest,
  TerminalRenameReply,
  TerminalRenameRequest,
  TerminalWindowRenameResult
} from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-window-rename'

function showRuntimePaneTitle(tabId: string, leafId: string, title: string | null): void {
  const store = useAppStore.getState()
  const layout = store.terminalLayoutsByTabId[tabId]
  if (!layout) {
    return
  }
  // Parked panes have no event listener; their next mount reads this same layout.
  const titlesByLeafId = { ...layout.titlesByLeafId }
  if (title) {
    titlesByLeafId[leafId] = title
  } else {
    delete titlesByLeafId[leafId]
  }
  const { titlesByLeafId: _previousTitles, ...layoutWithoutTitles } = layout
  const nextLayout: TerminalLayoutSnapshot =
    Object.keys(titlesByLeafId).length > 0
      ? { ...layoutWithoutTitles, titlesByLeafId }
      : layoutWithoutTitles
  store.setTabLayout(tabId, nextLayout)
  const detail: SetTerminalPaneTitleDetail = { tabId, leafId, title }
  window.dispatchEvent(new CustomEvent(SET_TERMINAL_PANE_TITLE_EVENT, { detail }))
}

export function applyRuntimePaneTitle({
  tabId,
  leafId,
  title
}: SetTerminalPaneTitleDetail): TerminalWindowRenameResult {
  const store = useAppStore.getState()
  const layout = store.terminalLayoutsByTabId[tabId]
  // A never-mounted tab's layout can be rootless and name its one pane elsewhere.
  const leafIds = layout?.root
    ? collectLayoutLeafIdsInOrder(layout.root)
    : [layout && resolveRootlessTerminalLayoutLeafId(layout)]
  if (!layout || !isTerminalLeafId(leafId) || !leafIds.includes(leafId)) {
    return { applied: false, title: null }
  }
  const normalizedTitle = title?.trim() || null
  if ((layout.titlesByLeafId?.[leafId] ?? null) === normalizedTitle) {
    return { applied: true, title: normalizedTitle }
  }
  const show = (): void => showRuntimePaneTitle(tabId, leafId, normalizedTitle)
  const worktreeId = findTerminalTabWorktreeId(store.tabsByWorktree, tabId)
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    worktreeId &&
    sendLayoutCommandToOwner(
      worktreeId,
      { type: 'renamePane', tabId, leafId, title: normalizedTitle },
      { apply: () => {}, asToday: show }
    )
  ) {
    return { applied: true, title: normalizedTitle }
  }
  show()
  return {
    applied: true,
    title: useAppStore.getState().terminalLayoutsByTabId[tabId]?.titlesByLeafId?.[leafId] ?? null
  }
}

export function applyRuntimeTerminalRename({
  tabId,
  title,
  recordInteraction
}: Omit<TerminalRenameRequest, 'requestId'>): TerminalWindowRenameResult {
  const store = useAppStore.getState()
  const owners = [...getTerminalTabOwnerWorktreeIds(store.tabsByWorktree, tabId)]
  const unifiedTab = findRenamableUnifiedTab(store.unifiedTabsByWorktree, tabId)
  if (owners.length === 0 && unifiedTab?.contentType !== 'terminal') {
    return { applied: false, title: null }
  }
  const normalizedTitle = title?.trim() || null
  store.setTabCustomTitle(
    tabId,
    normalizedTitle,
    recordInteraction === false ? { recordInteraction } : {}
  )
  const next = useAppStore.getState()
  const [ownerWorktreeId] = getTerminalTabOwnerWorktreeIds(next.tabsByWorktree, tabId)
  const storedTerminalTab = ownerWorktreeId
    ? next.tabsByWorktree[ownerWorktreeId]?.find((tab) => tab.id === tabId)
    : undefined
  if (storedTerminalTab) {
    return { applied: true, title: storedTerminalTab.customTitle ?? null }
  }
  const storedUnifiedTab = findRenamableUnifiedTab(next.unifiedTabsByWorktree, tabId)
  if (storedUnifiedTab?.contentType === 'terminal') {
    return { applied: true, title: storedUnifiedTab.customLabel ?? null }
  }
  return { applied: false, title: null }
}

export function handleRuntimePaneTitleRequest({
  requestId,
  ...detail
}: TerminalPaneTitleRequest): void {
  let reply: Omit<TerminalPaneTitleReply, 'requestId'> = { applied: false, title: null }
  try {
    reply = applyRuntimePaneTitle(detail)
  } catch (error) {
    console.error('Failed to set terminal pane title:', error)
    reply = {
      applied: false,
      title: null,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    if (requestId) {
      window.api.ui.replySetPaneTitle?.({ requestId, ...reply })
    }
  }
}

export function handleRuntimeTerminalRenameRequest({
  requestId,
  ...detail
}: TerminalRenameRequest): void {
  let reply: Omit<TerminalRenameReply, 'requestId'> = { applied: false, title: null }
  try {
    reply = applyRuntimeTerminalRename(detail)
  } catch (error) {
    console.error('Failed to rename terminal tab:', error)
    reply = {
      applied: false,
      title: null,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    if (requestId) {
      window.api.ui.replyRenameTerminal?.({ requestId, ...reply })
    }
  }
}
