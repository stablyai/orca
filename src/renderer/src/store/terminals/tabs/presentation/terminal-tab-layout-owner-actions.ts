import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '../../../types'
import { getTabIdFromPaneKey, type GeneratedTabTitleUpdate } from './terminal-tab-title-batch'
import { getTerminalTabOwnerWorktreeId } from '../../ownership/terminal-tab-owner-index'
import type { TerminalSlice, TerminalStoreGet } from '../../terminal-state'
import {
  sendRenamableTabChangeToLayoutOwner,
  sendTabChangeToLayoutOwner,
  type TabChange
} from './tab-change-through-layout-owner'
import {
  findColorableUnifiedTab,
  findRenamableUnifiedTab,
  indexRenamableUnifiedTabs
} from './renamable-unified-tab'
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
  get: TerminalStoreGet
): RoutedActions {
  const route = (
    tabId: string,
    change: TabChange,
    local: () => void,
    shown?: () => void,
    resolveTab?: typeof findRenamableUnifiedTab
  ): void => {
    sendRenamableTabChangeToLayoutOwner(get(), tabId, change, local, { shown }, resolveTab)
  }
  // The newest name the user committed per tab, until main's frame shows or refuses it.
  const committedTitles = new Map<string, string | null>()
  // The tab bar's own rename and color count as a use of terminal tabs, as the window's action does.
  const recordTabsInteraction = (): void => {
    void get().recordFeatureInteraction?.('terminal-tabs')
  }
  // Main derives owned-tab titles from its agent status; window titles only absent/server-owned tab-bar entries.
  const routeGeneratedTitles = (updates: readonly GeneratedTabTitleUpdate[]): void => {
    if (updates.length === 0) {
      return
    }
    const state = get()
    if (state.settings?.tabAutoGenerateTitle !== true) {
      return
    }
    const tabIndex =
      updates.length > 1 ? indexRenamableUnifiedTabs(state.unifiedTabsByWorktree) : null
    const local = updates.filter((update) => {
      const tabId = getTabIdFromPaneKey(update.paneKey) ?? ''
      const tab = tabIndex
        ? tabIndex.get(tabId)
        : findRenamableUnifiedTab(state.unifiedTabsByWorktree, tabId)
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
      // A chat's name lives on its host, not in the layout; only a host that cannot save it keeps
      // the name on the tab.
      const chat = findRenamableUnifiedTab(get().unifiedTabsByWorktree, tabId)
      if (chat?.contentType !== 'agent-session') {
        const byUser = opts?.recordInteraction !== false
        const latest = committedTitles.has(tabId)
          ? committedTitles.get(tabId)
          : terminalTab(get(), tabId)?.customTitle
        // Only a name the user changed renames the tab's agent session: applied titles and an
        // unchanged name committed on blur do not.
        const userRename = byUser && (latest ?? null) !== title ? { userRename: true as const } : {}
        if (byUser) {
          committedTitles.set(tabId, title)
        }
        const settle = (): void => {
          if (committedTitles.get(tabId) === title) {
            committedTitles.delete(tabId)
          }
        }
        sendRenamableTabChangeToLayoutOwner(
          get(),
          tabId,
          (id) => ({ type: 'renameTab', tabId: id, kind: 'custom', title, ...userRename }),
          () => {
            settle()
            actions.setTabCustomTitle(tabId, title, opts)
          },
          {
            shown: () => {
              settle()
              if (byUser) {
                recordTabsInteraction()
              }
            },
            refused: settle
          }
        )
        return
      }
      const action = captureStructuredChatRename(get, chat)
      // Write only the label locally; actions.setTabCustomTitle would re-enter host rename.
      const keepOnTab = (): Promise<boolean> =>
        new Promise((resolve) => {
          const applyLocal = () => {
            if (!action.aliasCurrent()) {
              resolve(false)
              return
            }
            get().setTabCustomLabel(chat.id, title, opts)
            resolve(true)
          }
          if (
            !sendTabChangeToLayoutOwner(
              get(),
              chat,
              (id) => ({ type: 'renameTab', tabId: id, kind: 'custom', title }),
              applyLocal,
              {
                shown: () => {
                  if (opts?.recordInteraction !== false) {
                    recordTabsInteraction()
                  }
                  resolve(true)
                },
                refused: () => resolve(false)
              }
            )
          ) {
            applyLocal()
          }
        })
      void import('@/runtime/native-chat/naming/structured-chat-rename')
        .then(({ renameStructuredChatTab }) =>
          renameStructuredChatTab(get, chat, title, opts, keepOnTab, action)
        )
        .catch((error) => {
          console.warn('[structured-chat-rename] rename did not start', error)
          toast.error(
            translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat")
          )
        })
        .finally(action.finish)
    },
    setTabColor: (tabId, color, opts) =>
      route(
        tabId,
        (id) => ({ type: 'setTabProps', tabId: id, color }),
        () => actions.setTabColor(tabId, color, opts),
        opts?.recordInteraction === false ? undefined : recordTabsInteraction,
        findColorableUnifiedTab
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
