import { useCallback, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useTopBarNotchPlan } from '@/app-shell/chrome/use-top-bar-notch-plan'
import type { TopBarNotchPlan } from '#shared/ui-chrome/window-notch-cutout'
import TabBar from '../../tab-bar/TabBar'
import { TabGroupStripActions } from './TabGroupStripActions'
import { TabWindowStripChips } from './TabWindowStripChips'
import { useTabGroupWorkspaceModel } from '../workspace-model/useTabGroupWorkspaceModel'
import { closeTerminalTab } from '../../terminal/tab-lifecycle/terminal-tab-actions'
import { resolveGroupTabFromVisibleId } from '../workspace-model/tab-group-visible-id'
import type { HoveredTabInsertion } from '../drag/tab-insertion'
import { toVisibleTabType, type TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { ClientHostedBrowserRow } from '#shared/browser/client-hosting/client-hosted-browser-rows'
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

function NotchSpacer({ width }: { width: number }): React.JSX.Element | null {
  if (width <= 0) {
    return null
  }
  return (
    <div
      data-notch-spacer=""
      aria-hidden
      className="shrink-0 pointer-events-none"
      style={{ width }}
    />
  )
}

function TabGroupStripNotchLayout({
  notchPlan,
  tabsContent,
  chips,
  dragHandle,
  actions,
  rightSpacer
}: {
  notchPlan: TopBarNotchPlan
  tabsContent: React.ReactNode
  chips: React.ReactNode
  dragHandle: React.ReactNode
  actions: React.ReactNode
  rightSpacer: React.ReactNode
}): React.JSX.Element {
  if (notchPlan.mode === 'covered') {
    return <NotchSpacer width={notchPlan.gapWidth} />
  }
  const isSplit = notchPlan.mode === 'split-left-tabs'
  const leadingSpacerWidth = notchPlan.mode === 'leading' ? notchPlan.leadingWidth : 0
  const middleSpacerWidth = isSplit ? notchPlan.gapWidth : 0
  const trailingSpacerWidth = notchPlan.mode === 'trailing' ? notchPlan.trailingWidth : 0
  // Keep child positions identical across notch modes so stateful controls/dialogs never remount.
  return (
    <>
      <NotchSpacer width={leadingSpacerWidth} />
      {/* Why: the tab-strip container excludes reserved spacers, so width rules see only shared room. */}
      <div
        className={
          isSplit
            ? 'contents'
            : '@container/tab-strip group/tab-strip-row flex h-pill min-w-0 flex-1 items-stretch self-center overflow-hidden'
        }
      >
        <div
          className={
            isSplit
              ? '@container/tab-strip group/tab-strip-row flex h-pill shrink-0 items-stretch self-center overflow-hidden'
              : 'contents'
          }
          style={isSplit ? { width: notchPlan.leftWidth } : undefined}
        >
          {tabsContent}
          {chips}
          {isSplit ? null : dragHandle}
        </div>
        <NotchSpacer width={middleSpacerWidth} />
        <div
          className={
            isSplit
              ? '@container/tab-strip group/tab-strip-row flex h-pill min-w-0 flex-1 items-center justify-end self-center overflow-hidden'
              : 'contents'
          }
        >
          {actions}
        </div>
      </div>
      {/* Why: this no-drag spacer keeps right-sidebar or host window controls clickable. */}
      {rightSpacer}
      <NotchSpacer width={trailingSpacerWidth} />
    </>
  )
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
  const innerStripRef = useRef<HTMLDivElement | null>(null)
  const notchPlan = useTopBarNotchPlan(innerStripRef, isTopEdge)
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
  const split = hasSplitGroups || model.workspacePaneExpanded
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

  const stripTabsContent = (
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
        onCloseSplitPane={split ? commands.closeGroup : undefined}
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
        onTogglePaneExpand={commands.togglePaneExpand}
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
  )
  const rightSpacer =
    reservedRightWidth !== undefined ? (
      <div
        className="shrink-0"
        style={{ ...RIGHT_TITLEBAR_SPACER_STYLE, width: reservedRightWidth }}
      />
    ) : reserveRightTitlebarSpace ? (
      <div data-window-controls-inset="" className="shrink-0" style={RIGHT_TITLEBAR_SPACER_STYLE} />
    ) : null

  return (
    <div
      className={`flex shrink-0 items-stretch border-b border-sidebar-border ${isTopEdge ? 'h-(--app-header-height)' : 'h-(--split-tab-strip-height)'}`}
      data-tab-group-strip-id={groupId}
      data-shell-top-strip={isShellTopStrip ? '' : undefined}
      data-worktree-id={worktreeId}
      onPointerDownCapture={holdTabStripPointerGesture}
    >
      {/* Why: app regions apply in DOM order, ignoring z-index, so the floating header's drag area and no-drag
          buttons only survive when this strip's drag surface starts after the spacer. */}
      {reserveCollapsedSidebarHeaderSpace && !sidebarOpen ? <CollapsedSidebarHeaderSpacer /> : null}
      {leading}
      <div
        ref={innerStripRef}
        className="flex min-w-0 flex-1 items-stretch overflow-hidden pr-1"
        data-terminal-focus-release-surface="true"
      >
        <TabGroupStripNotchLayout
          notchPlan={notchPlan}
          tabsContent={stripTabsContent}
          chips={<TabWindowStripChips worktreeId={worktreeId} groupId={groupId} />}
          dragHandle={
            reserveRightTitlebarSpace ? (
              <div className="workspace-tab-drag-handle w-10 min-w-0 @max-[203px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[243px]/tab-strip:hidden" />
            ) : null
          }
          actions={
            <TabGroupStripActions
              worktreeId={worktreeId}
              groupId={groupId}
              isFocused={isFocused}
              hasSplitGroups={split}
              expansion={model.paneExpansion}
              onCloseGroup={commands.closeGroup}
            />
          }
          rightSpacer={rightSpacer}
        />
      </div>
      {trailing}
    </div>
  )
}
