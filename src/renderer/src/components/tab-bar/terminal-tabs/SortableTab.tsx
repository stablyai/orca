import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { BotChatTabShareMark } from '@/components/bots/chat-tree/BotChatShareMark'
import { useMemberChatReason } from '@/lib/bots/use-bot-member-limit'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { chatPaneAddressTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import React, { useCallback, useEffect } from 'react'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { PaneRestoreButton } from '@/components/pane-header/PaneRestoreButton'
import { stripLeadingAgentTitleDecoration } from '../../../../../shared/agent-status/title/agent-title-decoration'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { basename } from '@/lib/path'
import { TerminalTabPaneList } from './TerminalTabPaneList'
import { TabRenameInput } from '../strip/TabRenameInput'
import { TabHoverCard } from '../strip/TabHoverCard'
import type { SortableTabProps } from './sortable-tab-props'

import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { getDropIndicatorClasses, getTabRootStateClasses } from '../strip/drop-indicator'
import { preventMiddleButtonDefault } from '../strip/middle-button-default-guard'
import { useSortableTabRename } from './use-sortable-tab-rename'
import { useTabRenameReturnFocus } from './use-tab-rename-return-focus'
import { SortableTabCloseButton } from './SortableTabCloseButton'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { useSortableTabContextMenu } from './use-sortable-tab-context-menu'
import { useSortableTabDrag } from './use-sortable-tab-drag'
import { type Translate, useTranslate } from '@/i18n/use-translate'
import { TAB_LABEL_WIDTH_CLASSES } from '../strip/tab-width-rules'
import { agentStateProgressLabel } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { tabAccessibleName, useActiveTabPrefix } from '../strip/active-tab-accessibility'
import { useTabStripSlotProps } from '../strip/use-tab-strip-slot-props'
import { useTabStripActivation } from '../strip/tab-strip-activation'
import { useTabContextMenuOpening } from '../strip/tab-context-menu-opening'
import { TabLeadingIcon, type TabLeadingIconSpec } from '../strip/TabLeadingIcon'
import {
  type TerminalTabActivityStatus,
  terminalTabActivityToAgentDotState,
  isTerminalTabActivityLive,
  terminalTabHasUnreadActivity
} from './terminal-tab-activity-status'
import { useTerminalTabActivity } from './use-terminal-tab-activity'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'

import { useNativeChatNamingFailure } from '../session-actions/use-native-chat-naming-failure'
import { ForkMarkedName } from '../../native-chat/fork/ForkMarkedName'
import { forkMarkedNameText } from '../../native-chat/fork/fork-marked-name-text'

import {
  LazyNativeChatNamingErrorBlock,
  LazyNativeChatNamingFailedDialog,
  LazySortableTabContextMenu
} from './sortable-tab-lazy-surfaces'

export default function SortableTab({
  tab,
  executionHostId,
  titleIsUserNamed = false,
  signalTitle,
  agent: tabAgent,
  unifiedTabId,
  groupId,
  tabCount,
  hasTabsToRight,
  hasTabsToLeft,
  isActive,
  isPinned,
  isExpanded,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseToRight,
  onCloseToLeft,
  onCloseSplitPane,
  onSetCustomTitle,
  onSetTabColor,
  onTogglePin,
  onToggleExpand,
  dragData,
  dropIndicator,
  canToggleViewMode = false,
  isChatView = false,
  onToggleViewMode,
  canSplitTerminal = true,
  nativeChat,
  namingFailure,
  closable = true,
  canPin = true,
  isBotHome = false,
  canContinueInTerminal = true,
  identityIcon,
  identityDetail,
  unread = false,
  fork
}: SortableTabProps): React.JSX.Element {
  const t = useTranslate()
  // Middle-click never closes a pinned tab; its × and menu Close ask first.
  const middleClickCloses = closable && !isPinned
  const naming = useNativeChatNamingFailure(namingFailure)
  const split = useAppStoreEntry(
    'terminalLayoutsByTabId',
    nativeChat ? null : tab.id,
    (layout) => layout?.root?.type === 'split'
  )
  // A chat's status and unread rows name it by its conversation's pane address.
  const statusTabId = nativeChat ? chatPaneAddressTabId(nativeChat.sessionId) : tab.id
  // Why: agent-completion unread exists even with terminal-attention off; collapse both sources to one primitive so unrelated tabs don't re-render.
  const hasUnreadActivity = useAppStoreFields(
    ['unreadTerminalTabs', 'unreadAgentCompletionPanes'],
    (s) =>
      unread ||
      terminalTabHasUnreadActivity({
        terminalTabId: tab.id,
        completionTabId: statusTabId,
        unreadTerminalTabs: s.unreadTerminalTabs,
        unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
      })
  )
  const { activityStatus, programProgress } = useTerminalTabActivity({
    id: statusTabId,
    title: signalTitle ?? tab.title,
    launchAgent: tab.launchAgent
  })

  // Why: shellOverride is stamped at create time, so changing the default shell later won't repaint existing tabs.
  const shellForIcon = tab.shellOverride

  // Why: with a provider icon shown, strip the agent's own leading glyph so the tab doesn't show two icons for one agent.
  const displayTitle =
    tab.customTitle ??
    (tabAgent && !titleIsUserNamed ? stripLeadingAgentTitleDecoration(tab.title) : tab.title)

  // Why: no transform/transition/opacity so tabs stay anchored during drag, only the insertion bar moves (see TabBar.tsx).
  const {
    open: menuOpen,
    openingId,
    onOpenChange: setMenuOpen,
    onComplete
  } = useSortableTabContextMenu()
  const hasOpenedMenu = useLatchedOpen(menuOpen)
  const renameBlockedReason = useMemberChatReason(
    useBotForWorkspace(tab.worktreeId),
    nativeChat?.sessionId ?? null
  )
  const {
    isEditing,
    renameValue,
    setRenameValue,
    handleRenameOpen,
    commitRename,
    cancelRename,
    setRenameInputElement
  } = useSortableTabRename({
    tabId: tab.id,
    title: tab.title,
    customTitle: tab.customTitle,
    onSetCustomTitle,
    renamable: closable && renameBlockedReason === null
  })
  const { renameOwnerRef, onRenameKeyDown } = useTabRenameReturnFocus({
    commitRename,
    cancelRename,
    tabId: tab.id,
    unifiedTabId,
    worktreeId: tab.worktreeId,
    groupId,
    isNativeChat: nativeChat !== undefined
  })
  // Why: a live working/needs-input state is newer than a prior-turn unread, so it owns the icon until the turn ends.
  const showUnreadActivity =
    hasUnreadActivity && !isEditing && !isTerminalTabActivityLive(activityStatus)

  const leadingIcon: TabLeadingIconSpec = {
    kind: 'terminal',
    agent: tabAgent,
    activityStatus,
    shell: shellForIcon,
    showUnreadActivity,
    progress: programProgress,
    identity: identityIcon,
    executionHostId
  }
  // Why: carry the tab's resolved leading icon into the drag overlay so dragged tabs match their resting avatar and status.
  const { attributes, listeners, setNodeRef } = useSortableTabDrag(tab.id, {
    ...dragData,
    agent: tabAgent,
    leadingIcon
  })

  // Why: webview clicks miss the renderer pointerdown Radix uses for outside-click, so dismiss on blur too.
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const dismiss = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [menuOpen, setMenuOpen])

  // Why: while editing, drop drag listeners so typing can't start a drag; attributes stay spread to keep dnd-kit a11y.
  const dragListeners = isEditing ? undefined : listeners
  const handleActivate = useCallback(() => {
    onActivate(tab.id)
  }, [onActivate, tab.id])
  // Why: defer activation to pointer-up so a drag doesn't switch tabs or steal focus mid-gesture (tab-strip-activation).
  const { onPointerDown, retirePendingActivation, onKeyDown } = useTabStripActivation({
    onActivate: handleActivate,
    disabled: isEditing
  })
  const handleMenuOpenChange = useTabContextMenuOpening(
    dragData.worktreeId,
    setMenuOpen,
    retirePendingActivation
  )
  const prefix = useActiveTabPrefix(
    isActive && !isEditing,
    isChatView ? 'agent-session' : dragData.tabType,
    tabAgent,
    executionHostId
  )
  const slotProps = useTabStripSlotProps(tab.id, isActive)
  const tabTitle = tab.customTitle ?? tab.title
  const accessibleName = prefix
    ? tabAccessibleName(
        prefix,
        fork ? forkMarkedNameText(t, displayTitle) : displayTitle,
        tabActivityLabel(activityStatus, showUnreadActivity, programProgress, t),
        identityDetail
      )
    : identityDetail
      ? `${tabTitle}, ${identityDetail}`
      : undefined
  const titleNode = fork ? <ForkMarkedName name={displayTitle} iconMark /> : displayTitle
  const tabRoot = (
    <div
      ref={setNodeRef}
      data-testid="sortable-tab"
      data-tab-id={tab.id}
      data-tab-title={tabTitle}
      data-closes-on-middle-click={middleClickCloses && !isEditing}
      data-pinned={isPinned ? 'true' : 'false'}
      // Expose rendered selection so E2E catches visual regressions missed by store-only assertions.
      aria-current={prefix ? true : undefined}
      data-active={isActive ? 'true' : 'false'}
      data-agent-activity-status={activityStatus}
      data-bot-home={isBotHome ? '' : undefined}
      // The drag handle's describedby owns the description, so the names join the tab's name.
      aria-label={accessibleName}
      {...attributes}
      {...dragListeners}
      className={`w-full group relative flex items-center h-pill px-2 text-xs cursor-pointer select-none ${getDropIndicatorClasses(dropIndicator ?? null)} ${getTabRootStateClasses(isActive)}`}
      onDoubleClick={(e) => {
        if (isEditing) {
          return
        }
        e.stopPropagation()
        handleRenameOpen()
      }}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        onPointerDown(
          e,
          dragListeners?.onPointerDown as ((event: React.PointerEvent<Element>) => void) | undefined
        )
      }}
      // Why: block middle-click auto-scroll; don't close here — removing the element pre-mouseup triggers a Linux X11 paste.
      onMouseDown={preventMiddleButtonDefault}
      onMouseUp={preventMiddleButtonDefault}
      onAuxClick={(e) => {
        if (isEditing) {
          return
        }
        if (e.button === 1) {
          e.preventDefault()
          e.stopPropagation()
          if (!middleClickCloses) {
            return
          }
          onClose(tab.id)
        }
      }}
    >
      {showUnreadActivity && (
        // Why: a real DOM child keeps both drop-indicator pseudo-elements free and pointer events reaching the tab.
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-[calc(var(--radius-md)-1px)] bg-annotation-highlight/10"
        />
      )}
      <TabLeadingIcon spec={leadingIcon} isActive={isActive} />
      {isEditing ? (
        <TabRenameInput
          ref={setRenameInputElement}
          value={renameValue}
          aria-label={t('auto.components.tab.bar.SortableTab.ab19f603eb', 'Rename tab {{value0}}', {
            value0: tabTitle
          })}
          onChange={(event) => setRenameValue(event.target.value)}
          onBlur={(event) => runOnFieldLeave(event.currentTarget, commitRename)}
          onKeyDown={onRenameKeyDown}
          // Why: stop bubbling so clicking inside the input doesn't activate the tab or start a dnd-kit drag.
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => {
            // Why: stopPropagation avoids outer tab activation/drag; preventDefault on middle-click blocks Linux X11 paste.
            event.stopPropagation()
            preventMiddleButtonDefault(event)
          }}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onAuxClick={(event) => event.stopPropagation()}
        />
      ) : (
        <span className={`${TAB_LABEL_WIDTH_CLASSES} mr-1 ${isBotHome ? 'font-semibold' : ''}`}>
          {titleNode}
        </span>
      )}
      {nativeChat ? (
        <BotChatTabShareMark
          workspaceId={tab.worktreeId}
          hostId={executionHostId}
          sessionId={nativeChat.sessionId}
        />
      ) : null}
      {tab.color && !isEditing && (
        <span
          data-tab-color-dot=""
          className="mr-1.5 size-2 rounded-full shrink-0"
          style={{ backgroundColor: tab.color }}
        />
      )}
      <span className="flex w-0 shrink-0 overflow-clip not-empty:w-5 motion-safe:transition-[width] motion-safe:duration-150 motion-safe:ease-out">
        {isExpanded && !isEditing && (
          <PaneRestoreButton
            className="tab-pane-restore flex size-4 shrink-0 items-center justify-center rounded-sm"
            onRestore={() => onToggleExpand(tab.id)}
          />
        )}
      </span>
      {!isEditing && closable && (
        <SortableTabCloseButton
          tabTitle={fork ? forkMarkedNameText(t, displayTitle) : tabTitle}
          isActive={isActive}
          isPinned={isPinned}
          onClose={() => onClose(tab.id)}
        />
      )}
    </div>
  )

  return (
    <ContextMenu open={menuOpen} onOpenChange={handleMenuOpenChange} modal={false}>
      <ContextMenuTrigger asChild>
        <div
          ref={renameOwnerRef}
          {...slotProps}
          onContextMenu={(event) => {
            // The hover card is portalled: React still routes its events through this slot.
            if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
              window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
              handleMenuOpenChange(true)
            }
          }}
        >
          {isEditing || menuOpen ? (
            tabRoot
          ) : (
            <TabHoverCard
              title={displayTitle}
              programNameIsProse={identityDetail !== undefined}
              description={fork?.describeSource}
              programName={
                identityDetail ??
                (tabAgent
                  ? getAgentLabel(tabAgent)
                  : shellForIcon
                    ? basename(shellForIcon)
                    : t('tabHoverCard.terminal', 'Terminal'))
              }
              icon={
                <TabLeadingIcon spec={{ ...leadingIcon, showUnreadActivity: false }} isActive />
              }
              panes={
                split
                  ? (dismiss) => (
                      <TerminalTabPaneList
                        tabId={tab.id}
                        worktreeId={tab.worktreeId}
                        executionHostId={executionHostId}
                        onActivate={onActivate}
                        dismiss={dismiss}
                      />
                    )
                  : undefined
              }
              alert={
                naming
                  ? (dismiss) => (
                      <React.Suspense fallback={null}>
                        <LazyNativeChatNamingErrorBlock naming={naming} onDismiss={dismiss} />
                      </React.Suspense>
                    )
                  : undefined
              }
            >
              {tabRoot}
            </TabHoverCard>
          )}
        </div>
      </ContextMenuTrigger>

      {hasOpenedMenu ? (
        <LazyOverlayBoundary
          boundaryId="tab.terminal-context-menu"
          openKey={menuOpen}
          onFail={() => setMenuOpen(false)}
        >
          <LazySortableTabContextMenu
            fallback={null}
            open={menuOpen}
            sessionSwitchOpening={openingId}
            onSessionSwitchComplete={onComplete}
            tab={tab}
            executionHostId={executionHostId}
            unifiedTabId={unifiedTabId}
            groupId={groupId}
            expansion={
              isActive && (nativeChat || canSplitTerminal)
                ? { expanded: isExpanded, toggle: () => onToggleExpand(tab.id) }
                : undefined
            }
            tabCount={tabCount}
            hasTabsToRight={hasTabsToRight}
            hasTabsToLeft={hasTabsToLeft}
            isPinned={isPinned}
            closable={closable}
            canPin={canPin}
            canContinueInTerminal={canContinueInTerminal}
            onClose={onClose}
            onCloseOthers={onCloseOthers}
            onCloseToRight={onCloseToRight}
            onCloseToLeft={onCloseToLeft}
            onCloseSplitPane={onCloseSplitPane}
            onRenameOpen={handleRenameOpen}
            renameBlockedReason={renameBlockedReason}
            onSetTabColor={onSetTabColor}
            onTogglePin={onTogglePin}
            canToggleViewMode={canToggleViewMode}
            isChatView={isChatView}
            onToggleViewMode={onToggleViewMode}
            nativeChat={nativeChat}
          />
        </LazyOverlayBoundary>
      ) : null}
      {naming ? (
        <React.Suspense fallback={null}>
          <LazyNativeChatNamingFailedDialog naming={naming} chatName={displayTitle} />
        </React.Suspense>
      ) : null}
    </ContextMenu>
  )
}

function tabActivityLabel(
  status: TerminalTabActivityStatus,
  unread: boolean,
  progress: number | undefined,
  t: Translate
) {
  if (unread) {
    return t('auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea', 'Unread agent completion')
  }
  const dot = terminalTabActivityToAgentDotState(status)
  return dot && agentStateProgressLabel(dot, progress, agentStateLabel(dot, t))
}
