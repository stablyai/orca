import { useCallback, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import TabBar from '../../tab-bar/TabBar'
import { TabFolderRailHost } from '../../tab-bar/folders/tab-folder-rail-host'
import { useTabFoldersEnabled } from '../../tab-bar/folders/tab-folders-setting'
import { TabGroupStripActions } from './TabGroupStripActions'
import { TabWindowStripChips } from './TabWindowStripChips'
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

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_CLIENT_HOSTED_ROWS: readonly ClientHostedBrowserRow[] = []

type TabGroupHeaderStripProps = {
  groupId: string
  worktreeId: string
  isFocused: boolean
  hasSplitGroups: boolean
  isTopEdge?: boolean
  isShellTopStrip?: boolean
  /** Overrides the right titlebar reserve for hosts that draw their own window chrome. */
  reservedRightWidth?: number
  reserveClosedExplorerToggleSpace: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
  leading?: React.ReactNode
  trailing?: React.ReactNode
  hoveredTabInsertion: HoveredTabInsertion | null
}

/** Visible tab-group strip; unmounted while the workspace is hidden so background title batches do zero strip work. */

const RIGHT_TITLEBAR_SPACER_STYLE: React.CSSProperties & { WebkitAppRegion: string } = {
  width: 'calc(40px + var(--window-controls-width, 0px))',
  WebkitAppRegion: 'no-drag'
}
export function TabGroupHeaderStrip({
  groupId,
  worktreeId,
  isFocused,
  hasSplitGroups,
  isTopEdge = true,
  isShellTopStrip = false,
  reservedRightWidth,
  reserveClosedExplorerToggleSpace,
  reserveCollapsedSidebarHeaderSpace,
  leading,
  trailing,
  hoveredTabInsertion
}: TabGroupHeaderStripProps): React.JSX.Element {
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const sidebarOpen = useAppStoreKey('sidebarOpen')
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
  const ownsClientHostedRows = useAppStoreKey(
    'groupsByWorktree',
    (groupsByWorktree) =>
      resolveClientHostedBrowserRowStripGroupId(groupsByWorktree[worktreeId] ?? EMPTY_GROUPS) ===
      groupId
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

  const foldersEnabled = useTabFoldersEnabled()
  const hasFolders =
    useAppStoreKey('groupsByWorktree', (groupsByWorktree) =>
      Boolean(groupsByWorktree[worktreeId]?.find((group) => group.id === groupId)?.folders?.length)
    ) && foldersEnabled
  const [railHost, setRailHost] = useState<HTMLDivElement | null>(null)

  // Why: the tab-strip container excludes reserved spacers, so width rules see only shared room.
  const strip = (
    <div className="@container/tab-strip group/tab-strip-row flex h-pill min-w-0 flex-1 items-stretch self-center overflow-hidden">
      <div className="min-w-0 flex-1 h-full overflow-hidden">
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
      <TabWindowStripChips worktreeId={worktreeId} groupId={groupId} />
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
  )
  // Why: this no-drag spacer keeps right-sidebar or host window controls clickable.
  const rightSpacer =
    reservedRightWidth !== undefined ? (
      <div
        className="shrink-0"
        style={{ ...RIGHT_TITLEBAR_SPACER_STYLE, width: reservedRightWidth }}
      />
    ) : reserveRightTitlebarSpace ? (
      <div className="shrink-0" style={RIGHT_TITLEBAR_SPACER_STYLE} />
    ) : null
  const heightClass = isTopEdge ? 'h-(--app-header-height)' : 'h-(--split-tab-strip-height)'
  const stripRoot = {
    'data-tab-group-strip-id': groupId,
    'data-shell-top-strip': isShellTopStrip ? '' : undefined,
    'data-worktree-id': worktreeId,
    onPointerDownCapture: holdTabStripPointerGesture
  }
  const collapsedSidebarSpacer =
    reserveCollapsedSidebarHeaderSpace && !sidebarOpen ? <CollapsedSidebarHeaderSpacer /> : null

  // Folders take the header row as a rail of chips and move the strip to its own row below. The
  // strip's row keeps its place in the tree either way, so the tab bar is not remounted.
  const railRow = hasFolders ? (
    <div
      className={`flex shrink-0 items-stretch ${heightClass}`}
      data-terminal-focus-release-surface="true"
    >
      {collapsedSidebarSpacer}
      {leading}
      <div ref={setRailHost} className="flex min-w-0 flex-1 items-center overflow-hidden px-1.5" />
      {rightSpacer}
      {trailing}
    </div>
  ) : null
  return (
    <div
      className={
        hasFolders
          ? 'flex shrink-0 flex-col border-b border-sidebar-border'
          : `flex shrink-0 items-stretch border-b border-sidebar-border ${heightClass}`
      }
      {...stripRoot}
    >
      {railRow}
      {/* Why: app regions apply in DOM order, ignoring z-index, so the floating header's drag area and no-drag
          buttons only survive when this strip's drag surface starts after the spacer. */}
      {hasFolders ? null : collapsedSidebarSpacer}
      {hasFolders ? null : leading}
      <div
        className={
          hasFolders
            ? 'flex h-(--split-tab-strip-height) shrink-0 items-stretch overflow-hidden px-1.5 [&_[data-tab-strip-slot]>*]:max-w-[420px]!'
            : 'flex min-w-0 flex-1 items-stretch overflow-hidden pr-1'
        }
        data-terminal-focus-release-surface="true"
      >
        <TabFolderRailHost value={hasFolders ? railHost : undefined}>{strip}</TabFolderRailHost>
        {hasFolders ? null : rightSpacer}
      </div>
      {hasFolders ? null : trailing}
    </div>
  )
}
