import type { AppState } from '../../../types'
import { getTabIdFromPaneKey, type GeneratedTabTitleUpdate } from './terminal-tab-title-batch'
import { getTerminalTabOwnerWorktreeId } from '../../ownership/terminal-tab-owner-index'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../../terminal-state'
import {
  sendRenamableTabChangeToLayoutOwner,
  type TabChange
} from './tab-change-through-layout-owner'
import { drawTabAppearanceInStore } from './terminal-tab-appearance'
import { findRenamableUnifiedTab } from './renamable-unified-tab'
import { captureStructuredChatRename } from '@/runtime/native-chat/naming/structured-chat-rename-action'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'

type RoutedActions = Pick<
  TerminalSlice,
  | 'setTabCustomTitle'
  | 'setTabColor'
  | 'setAiVaultTabTitle'
  | 'setGeneratedTabTitleFromAgentPrompt'
  | 'setGeneratedTabTitlesFromAgentPrompts'
  | 'clearTabLaunchAgent'
>

function terminalTab(state: AppState, tabId: string) {
  const owner = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
  return owner ? state.tabsByWorktree[owner]?.find((tab) => tab.id === tabId) : undefined
}

/** Route every tab change through main’s copy/frame; run window action only when main is unasked or paired server owns the tab. */
export function routeTerminalTabChangesThroughLayoutOwner(
  actions: RoutedActions,
  set: TerminalStoreSet,
  get: TerminalStoreGet
): RoutedActions {
  const route = (
    tabId: string,
    change: TabChange,
    local: () => void,
    shown?: () => void,
    drawAhead?: () => void
  ): void => {
    sendRenamableTabChangeToLayoutOwner(get(), tabId, change, local, { shown, drawAhead })
  }
  // The tab bar's own rename and color count as a use of terminal tabs, as the window's action does.
  const recordTabsInteraction = (): void => {
    void get().recordFeatureInteraction?.('terminal-tabs')
  }
  // Main derives owned-tab titles from its agent status; window titles only absent/server-owned tab-bar entries.
  const routeGeneratedTitles = (updates: readonly GeneratedTabTitleUpdate[]): void => {
    const state = get()
    const local = updates.filter((update) => {
      const tab = findRenamableUnifiedTab(
        state.unifiedTabsByWorktree,
        getTabIdFromPaneKey(update.paneKey) ?? ''
      )
      if (!tab) {
        return true
      }
      // A twin (an owner the window cannot resolve) main refuses, so the window titles it as before.
      const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: tab.worktreeId })
      return owner.kind !== 'resolved' || owner.environmentId !== null
    })
    if (local.length > 0) {
      actions.setGeneratedTabTitlesFromAgentPrompts(local)
    }
  }
  return {
    setTabCustomTitle: (tabId, title, opts) => {
      const renameOnTab = () =>
        route(
          tabId,
          (id) => ({ type: 'renameTab', tabId: id, kind: 'custom', title }),
          () => actions.setTabCustomTitle(tabId, title, opts),
          opts?.recordInteraction === false ? undefined : recordTabsInteraction,
          () =>
            drawTabAppearanceInStore(set, tabId, {
              terminal: { customTitle: title },
              unified: { customLabel: title }
            })
        )
      // A chat's name lives on its host, not in the layout; only a host too old to save it keeps
      // the name on the tab.
      const chat = findRenamableUnifiedTab(get().unifiedTabsByWorktree, tabId)
      if (chat?.contentType !== 'agent-session') {
        renameOnTab()
        return
      }
      const action = captureStructuredChatRename(get, chat)
      void import('@/runtime/native-chat/naming/structured-chat-rename')
        .then(({ renameStructuredChatTab }) =>
          renameStructuredChatTab(get, chat, title, opts, renameOnTab, action)
        )
        .finally(action.finish)
    },
    setTabColor: (tabId, color, opts) =>
      route(
        tabId,
        (id) => ({ type: 'setTabProps', tabId: id, color }),
        () => actions.setTabColor(tabId, color, opts),
        opts?.recordInteraction === false ? undefined : recordTabsInteraction,
        () =>
          drawTabAppearanceInStore(set, tabId, {
            terminal: { color },
            unified: { color }
          })
      ),
    setAiVaultTabTitle: (tabId, title) => {
      const current = terminalTab(get(), tabId)?.aiVaultTitle ?? null
      if (JSON.stringify(current) === JSON.stringify(title ?? null)) {
        actions.setAiVaultTabTitle(tabId, title)
        return
      }
      route(
        tabId,
        (id) => ({ type: 'renameTab', tabId: id, kind: 'aiVault', title }),
        () => actions.setAiVaultTabTitle(tabId, title)
      )
    },
    setGeneratedTabTitleFromAgentPrompt: (paneKey, prompt, options) => {
      // Why: called on every agent status; only a tab that would get a title is worth a dry run.
      if (get().settings?.tabAutoGenerateTitle === true && prompt.length > 0) {
        routeGeneratedTitles([{ paneKey, prompt, options }])
      }
    },
    setGeneratedTabTitlesFromAgentPrompts: routeGeneratedTitles,
    clearTabLaunchAgent: (tabId) => {
      if (!terminalTab(get(), tabId)?.launchAgent) {
        actions.clearTabLaunchAgent(tabId)
        return
      }
      route(
        tabId,
        (id) => ({ type: 'setTabProps', tabId: id, clearLaunchAgent: true }),
        () => actions.clearTabLaunchAgent(tabId)
      )
    }
  }
}
