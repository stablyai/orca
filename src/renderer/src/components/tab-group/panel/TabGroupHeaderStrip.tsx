import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import TabBar from '../../tab-bar/TabBar'
import { TabGroupStripActions } from './TabGroupStripActions'
import { useTabGroupWorkspaceModel } from '../workspace-model/useTabGroupWorkspaceModel'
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
import { holdTabStripPointerGestureUntilRelease } from '../../tab-bar/strip/tab-strip-pointer-gesture'
import type { TabGroupHostChrome } from '../TabGroupPanel'

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_CLIENT_HOSTED_ROWS: readonly ClientHostedBrowserRow[] = []

type TabGroupHeaderStripProps = {
  groupId: string
  worktreeId: string
  isFocused: boolean
  hasSplitGroups: boolean
  hostChrome: TabGroupHostChrome
  touchesTopRight: boolean
  reserveClosedExplorerToggleSpace: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}

/** Visible tab-group strip; unmounted while the workspace is hidden so background title batches do zero strip work. */
export function TabGroupHeaderStrip({
  groupId,
  worktreeId,
  isFocused,
  hasSplitGroups,
  hostChrome,
  touchesTopRight,
  reserveClosedExplorerToggleSpace,
  reserveCollapsedSidebarHeaderSpace,
  hoveredTabInsertion
}: TabGroupHeaderStripProps): React.JSX.Element {
  const rightSidebarOpen = useAppStore((state) => state.rightSidebarOpen)
  const sidebarOpen = useAppStore((state) => state.sidebarOpen)
  const reserveRightTitlebarSpace = reserveClosedExplorerToggleSpace && !rightSidebarOpen
  const model = useTabGroupWorkspaceModel({ groupId, worktreeId })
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

  const holdTabStripPointerGesture = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const targetWindow = event.currentTarget.ownerDocument.defaultView
    if (!targetWindow) {
      return
    }
    const target = event.target
    const revealsSelectedTab =
      event.button === 0 && target instanceof Element && Boolean(target.closest('[data-tab-id]'))
    holdTabStripPointerGestureUntilRelease(targetWindow, event.pointerId, revealsSelectedTab)
  }, [])

  return (
    <div
      className={`flex h-(--workspace-tab-row-height) shrink-0 items-stretch border-b border-border bg-tab-bar${hostChrome.kind === 'floating-panel' ? ' cursor-grab select-none active:cursor-grabbing' : ''}`}
      data-tab-group-strip-id={groupId}
      data-worktree-id={worktreeId}
      onPointerDownCapture={holdTabStripPointerGesture}
    >
      {/* Why: app regions apply in DOM order, ignoring z-index, so the floating header's drag area and no-drag
          buttons only survive when this strip's drag surface starts after the spacer. */}
      {reserveCollapsedSidebarHeaderSpace && !sidebarOpen ? (
        <div className="shrink-0" style={{ width: 'var(--collapsed-sidebar-header-width)' }} />
      ) : null}
      <div
        className="flex min-w-0 flex-1 items-stretch pr-1"
        data-terminal-focus-release-surface={hostChrome.kind === 'main-window' ? 'true' : undefined}
      >
        {/* Why: the tab-strip container excludes reserved spacers, so width rules see only shared room. */}
        <div className="@container/tab-strip group/tab-strip-row flex min-w-0 flex-1 items-stretch">
          <div className="min-w-10 flex-1 h-full">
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
              onOpenFileTab={commands.openFileTab}
              newTabMenuSurface={
                hostChrome.kind === 'floating-panel' ? 'floating-panel' : undefined
              }
              tabStripChrome={hostChrome.kind === 'floating-panel' ? 'floating-panel' : undefined}
              onSetCustomTitle={commands.setTabCustomTitle}
              onSetTabColor={commands.setTabColor}
              onTogglePaneExpand={commands.toggleTerminalPaneExpand}
              editorFiles={editorItems}
              browserTabs={browserItems}
              clientHostedBrowserRows={clientHostedRows}
              groupActiveTabId={activeTab?.id ?? null}
              agentSessionTabs={agentSessionItems}
              activeFileId={
                activeTab && toVisibleTabType(activeTab.contentType) !== 'editor'
                  ? null
                  : activeTab?.id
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
                  (candidate) =>
                    candidate.entityId === browserTabId && candidate.contentType === 'browser'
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
            />
          </div>
          {/* Why: preserve a window-drag handle in narrow strips without clipping controls. */}
          {reserveRightTitlebarSpace ? (
            <div className="workspace-tab-drag-handle w-10 min-w-0 @max-[203px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[243px]/tab-strip:hidden" />
          ) : null}
          <TabGroupStripActions
            worktreeId={worktreeId}
            groupId={groupId}
            isFocused={isFocused}
            hasSplitGroups={hasSplitGroups}
            onCloseGroup={commands.closeGroup}
          />
        </div>
        {hostChrome.kind === 'floating-panel' && touchesTopRight
          ? hostChrome.topRightTrailing
          : null}
        {/* Why: this no-drag spacer keeps right-sidebar controls clickable. */}
        {reserveRightTitlebarSpace ? (
          <div
            className="shrink-0"
            style={
              {
                width: 'calc(40px + var(--window-controls-width, 0px))',
                WebkitAppRegion: 'no-drag'
              } as React.CSSProperties
            }
          />
        ) : null}
      </div>
    </div>
  )
}
