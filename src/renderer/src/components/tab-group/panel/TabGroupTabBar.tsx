import { useAppStore } from '../../../store/index'
import TabBar from '../../tab-bar/TabBar'
import type { TabStripOrientation } from '../../tab-bar/strip/tab-strip-orientation'
import type { useTabGroupWorkspaceModel } from '../workspace-model/useTabGroupWorkspaceModel'
import { closeTerminalTab } from '../../terminal/tab-lifecycle/terminal-tab-actions'
import { resolveGroupTabFromVisibleId } from '../workspace-model/tab-group-visible-id'
import type { HoveredTabInsertion } from '../drag/tab-insertion'
import {
  toVisibleTabType,
  type TabGroup
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ClientHostedBrowserRow } from '../../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { useClientHostedBrowserRows } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { resolveClientHostedBrowserRowStripGroupId } from '../../tab-bar/browser-tabs/client-hosted-browser-row-strip-placement'

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_CLIENT_HOSTED_ROWS: readonly ClientHostedBrowserRow[] = []

/** A group's tabs, wired to its workspace commands, for whichever strip placement draws them. */
export function TabGroupTabBar({
  model,
  groupId,
  worktreeId,
  isFocused,
  hasSplitGroups,
  hoveredTabInsertion,
  orientation
}: {
  model: ReturnType<typeof useTabGroupWorkspaceModel>
  groupId: string
  worktreeId: string
  isFocused: boolean
  hasSplitGroups: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  orientation?: TabStripOrientation
}): React.JSX.Element {
  const {
    activeTab,
    agentSessionItems,
    browserItems,
    commands,
    editorItems,
    tabBarOrder,
    terminalTabs
  } = model
  // Why: one strip owns the worktree's client-hosted rows, or every split repeats them.
  const ownsClientHostedRows = useAppStore(
    (state) =>
      resolveClientHostedBrowserRowStripGroupId(
        state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS
      ) === groupId
  )
  const worktreeClientHostedRows = useClientHostedBrowserRows(worktreeId)
  const clientHostedRows = ownsClientHostedRows
    ? worktreeClientHostedRows
    : EMPTY_CLIENT_HOSTED_ROWS

  return (
    <TabBar
      tabs={terminalTabs}
      activeTabId={
        activeTab?.contentType === 'terminal'
          ? activeTab.entityId
          : activeTab && toVisibleTabType(activeTab.contentType) === 'agent-session'
            ? activeTab.id
            : null
      }
      groupId={groupId}
      isFocused={hasSplitGroups && isFocused}
      onCloseSplitPane={hasSplitGroups ? commands.closeGroup : undefined}
      worktreeId={worktreeId}
      expandedPaneByTabId={model.expandedPaneByTabId}
      onActivate={commands.activateTerminal}
      onClose={(terminalId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, terminalId)
        if (
          item?.contentType === 'terminal' ||
          item?.contentType === 'agent-session' ||
          item?.contentType === 'room'
        ) {
          commands.closeItem(item.id)
          return
        }
        closeTerminalTab(terminalId, { reason: 'user' })
      }}
      onCloseOthers={(visibleId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, visibleId)
        if (item) {
          commands.closeOthers(item.id)
        }
      }}
      onCloseToRight={(visibleId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, visibleId)
        if (item) {
          commands.closeToRight(item.id)
        }
      }}
      onCloseToLeft={(visibleId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, visibleId)
        if (item) {
          commands.closeToLeft(item.id)
        }
      }}
      onNewTerminalTab={commands.newTerminalTab}
      onNewTerminalWithShell={commands.newTerminalWithShell}
      onNewBrowserTab={commands.newBrowserTab}
      onNewSimulatorTab={commands.newSimulatorTab}
      onOpenEntry={commands.openEntry}
      onNewFileTab={commands.newFileTab}
      onSetCustomTitle={commands.setTabCustomTitle}
      onSetTabColor={commands.setTabColor}
      onTogglePaneExpand={commands.toggleTerminalPaneExpand}
      editorFiles={editorItems}
      browserTabs={browserItems}
      clientHostedBrowserRows={clientHostedRows}
      groupActiveTabId={activeTab?.id ?? null}
      agentSessionTabs={agentSessionItems}
      activeFileId={
        activeTab && toVisibleTabType(activeTab.contentType) !== 'editor' ? null : activeTab?.id
      }
      activeBrowserTabId={activeTab?.contentType === 'browser' ? activeTab.entityId : null}
      activeSimulatorTabId={activeTab?.contentType === 'simulator' ? activeTab.id : null}
      activeTabType={activeTab ? toVisibleTabType(activeTab.contentType) : 'editor'}
      onActivateFile={commands.activateEditor}
      onCloseFile={commands.closeItem}
      onActivateBrowserTab={commands.activateBrowser}
      onActivateAgentSession={commands.activateAgentSession}
      onCloseBrowserTab={(browserTabId) => {
        const item = model.groupTabs.find(
          (candidate) => candidate.entityId === browserTabId && candidate.contentType === 'browser'
        )
        if (item) {
          commands.closeItem(item.id)
        }
      }}
      onDuplicateBrowserTab={commands.duplicateBrowserTab}
      onCloseAllFiles={commands.closeAllEditorTabsInGroup}
      onMakePreviewFilePermanent={(_fileId, tabId) => {
        if (!tabId) {
          return
        }
        const item = model.groupTabs.find((candidate) => candidate.id === tabId)
        if (!item) {
          return
        }
        commands.makePreviewFilePermanent(item.entityId, item.id)
      }}
      onPinFile={(_fileId, tabId) => {
        if (!tabId) {
          return
        }
        const item = model.groupTabs.find((candidate) => candidate.id === tabId)
        if (!item) {
          return
        }
        commands.pinFile(item.entityId, item.id)
      }}
      tabBarOrder={tabBarOrder}
      hoveredTabInsertion={hoveredTabInsertion}
      orientation={orientation}
    />
  )
}
