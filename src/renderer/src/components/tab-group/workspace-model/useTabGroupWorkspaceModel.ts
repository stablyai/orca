import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useWorkspacePaneExpansion } from '../expanded-tab-group'
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import type { TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '../../../store/index'
import {
  createTabGroupItemSelectors,
  useTabGroupItemProjections
} from './useTabGroupItemProjections'
import { useTabGroupTabCloseCommands } from './useTabGroupTabCloseCommands'
import { useTabGroupCloseScopeCommands } from './useTabGroupCloseScopeCommands'
import { useTabGroupActivationCommands } from './useTabGroupActivationCommands'
import { useTabGroupCreationCommands } from './useTabGroupCreationCommands'
import { appStoreActions } from '@/store/actions'

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_BROWSER_TABS: readonly BrowserWorkspace[] = []
const EMPTY_TERMINAL_TABS: readonly TerminalTab[] = []

export function useTabGroupWorkspaceModel({
  groupId,
  worktreeId
}: {
  groupId: string
  worktreeId: string
}) {
  const {
    selectGroupTabs,
    selectEditorItems,
    selectExpandedPaneByTabId,
    selectTerminalLayoutsByTabId
  } = useMemo(() => createTabGroupItemSelectors(worktreeId, groupId), [worktreeId, groupId])
  const worktreeState = useAppStore(
    useShallow((state) => ({
      // Why: reuse stable EMPTY_* fallbacks; fresh `?? []` arrays break Zustand v5 snapshot identity and cause an infinite render loop.
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
      groupTabs: selectGroupTabs(state),
      terminalTabs: state.tabsByWorktree[worktreeId] ?? EMPTY_TERMINAL_TABS,
      browserTabs: state.browserTabsByWorktree[worktreeId] ?? EMPTY_BROWSER_TABS,
      expandedPaneByTabId: selectExpandedPaneByTabId(state),
      terminalLayoutsByTabId: selectTerminalLayoutsByTabId(state),
      generatedTabTitlesEnabled: state.settings?.tabAutoGenerateTitle === true,
      mobileEmulatorEnabled: state.settings?.mobileEmulatorEnabled !== false
    }))
  )
  const editorItems = useAppStore(selectEditorItems)

  const focusGroup = appStoreActions.focusGroup
  const makePreviewFilePermanent = appStoreActions.makePreviewFilePermanent
  const pinFile = appStoreActions.pinFile
  const setTabCustomTitle = appStoreActions.setTabCustomTitle
  const setTabColor = appStoreActions.setTabColor

  const {
    group,
    groupTabs,
    activeTab,
    terminalTabs,
    browserItems,
    agentSessionItems,
    tabBarOrder
  } = useTabGroupItemProjections({ groupId, worktreeId, worktreeState })

  const { closeItem, closeMany } = useTabGroupTabCloseCommands({ worktreeId })

  const { closeGroup, closeAllEditorTabsInGroup, closeOthers, closeToRight, closeToLeft } =
    useTabGroupCloseScopeCommands({
      groupId,
      worktreeId,
      closeItem,
      closeMany
    })

  const {
    activateTerminal,
    toggleTerminalPaneExpand,
    activateEditor,
    activateBrowser,
    activateAgentSession
  } = useTabGroupActivationCommands({ groupId, worktreeId, groupTabs, worktreeState })

  const terminalId = activeTab?.contentType === 'terminal' ? activeTab.entityId : undefined
  const canExpandTerminal = useAppStoreEntry('canExpandPaneByTabId', terminalId ?? null)
  const splitTerminal = terminalId && canExpandTerminal
  const workspacePaneId = terminalId ?? activeTab?.id
  const availableExpansion = useWorkspacePaneExpansion(worktreeId, workspacePaneId)
  // Other content only fills the workspace by pane shortcut, so it offers just the way back.
  const workspaceExpansion =
    terminalId || activeTab?.contentType === 'agent-session' || availableExpansion?.expanded
      ? availableExpansion
      : undefined
  const expandedId = workspaceExpansion?.expanded && !splitTerminal ? workspacePaneId : undefined
  const expandedPaneByTabId = useMemo(
    () =>
      expandedId
        ? { ...worktreeState.expandedPaneByTabId, [expandedId]: true }
        : worktreeState.expandedPaneByTabId,
    [expandedId, worktreeState.expandedPaneByTabId]
  )
  const paneExpansion = splitTerminal
    ? {
        expanded: expandedPaneByTabId[terminalId] === true,
        toggle: () => toggleTerminalPaneExpand(terminalId)
      }
    : workspaceExpansion

  const creationCommands = useTabGroupCreationCommands({ groupId, worktreeId, worktreeState })

  return {
    group,
    activeTab,
    browserItems,
    editorItems,
    agentSessionItems,
    terminalTabs,
    tabBarOrder,
    groupTabs,
    expandedPaneByTabId,
    workspacePaneExpanded: workspaceExpansion?.expanded === true,
    paneExpansion,
    commands: {
      focusGroup: () => {
        focusGroup(worktreeId, groupId)
      },
      activateAgentSession,
      activateBrowser,
      activateEditor,
      activateTerminal,
      closeAllEditorTabsInGroup,
      closeGroup,
      closeItem,
      closeOthers,
      closeToRight,
      closeToLeft,
      ...creationCommands,
      makePreviewFilePermanent,
      pinFile,
      setTabColor,
      setTabCustomTitle,
      togglePaneExpand: (visibleId: string) => {
        if (!splitTerminal && workspaceExpansion && visibleId === workspacePaneId) {
          workspaceExpansion.toggle()
        } else {
          toggleTerminalPaneExpand(visibleId)
        }
      }
    }
  }
}
