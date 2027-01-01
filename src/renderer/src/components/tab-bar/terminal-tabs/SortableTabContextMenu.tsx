import { BotChatTabShareMenu } from '@/components/bots/chat-tree/BotChatShareMenu'
import { PaneExpandMenuItem, type PaneExpansion } from '@/components/pane-header/PaneExpandAndClose'
import { CopyX, Pencil, Pin, PinOff, RefreshCw, SquareTerminal, Timer, X } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuContent
} from '@/components/ui/context-menu'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { formatShortcutLabel, useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useTranslate } from '@/i18n/use-translate'
import { TerminalTabSplitMenuSection } from '../pane-actions/TerminalTabSplitMenuSection'
import { TabSessionSurfaceSwitchMenuItems } from '../session-actions/TabSessionSurfaceSwitchMenuItems'
import type { NativeChatTabSession } from '../session-actions/tab-session-history-switch'
import { CopyTabIdMenuItem } from '../pane-actions/CopyTabIdMenuItem'
import {
  ConversationMarkdownMenuItem,
  readStructuredConversationMarkdown
} from '@/components/native-chat/messages/actions/ConversationMarkdownMenuItem'
import { useAppStore } from '@/store/index'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAllowAutoClose } from './use-allow-auto-close'
import { useRegenerateTabTitle } from './use-regenerate-tab-title'
import { CloseSplitPaneMenuItem } from '../pane-actions/CloseSplitPaneMenuItem'
import { TabColorPickerRow } from './TabColorPickerRow'

type SortableTabContextMenuProps = {
  tab: Pick<TerminalTab, 'id' | 'worktreeId' | 'color'>
  executionHostId?: string
  unifiedTabId: string
  groupId: string
  isActive: boolean
  expansion?: PaneExpansion
  open: boolean
  tabCount: number
  hasTabsToRight: boolean
  hasTabsToLeft: boolean
  isPinned: boolean
  /** See `SortableTabProps.closable`. */
  closable?: boolean
  /** See `SortableTabProps.canPin`. */
  canPin?: boolean
  /** See `SortableTabProps.canContinueInTerminal`. */
  canContinueInTerminal?: boolean
  onSessionSwitchComplete?: () => void
  sessionSwitchOpening?: number | null
  onActivate: (tabId: string) => void
  onClose: (tabId: string) => void
  onCloseOthers: (tabId: string) => void
  onCloseToRight: (tabId: string) => void
  onCloseToLeft: (tabId: string) => void
  onCloseSplitPane?: () => void
  onRenameOpen: () => void
  renameBlockedReason?: string | null
  onSetTabColor: (tabId: string, color: string | null) => void
  onTogglePin: () => void
  /** Only terminal-backed agent tabs can switch view; structured chats have no terminal beneath them. */
  canToggleViewMode?: boolean
  /** Select the destination label/icon from the tab’s current chat/terminal view. */
  isChatView?: boolean
  onToggleViewMode?: () => void
  canSplitTerminal?: boolean
  nativeChat?: NativeChatTabSession
}

export function SortableTabContextMenu({
  tab,
  executionHostId,
  unifiedTabId,
  groupId,
  isActive,
  expansion,
  open,
  tabCount,
  isPinned,
  closable = true,
  canPin = true,
  canContinueInTerminal = true,
  onSessionSwitchComplete,
  sessionSwitchOpening,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseSplitPane,
  onRenameOpen,
  renameBlockedReason,
  onSetTabColor,
  onTogglePin,
  canToggleViewMode = false,
  isChatView = false,
  onToggleViewMode,
  canSplitTerminal = true,
  nativeChat
}: SortableTabContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  const splitRightShortcut = formatShortcutLabel('terminal.splitRight', keybindings)
  const splitDownShortcut = formatShortcutLabel('terminal.splitDown', keybindings)

  const splitTerminal = useAppStoreEntry('canExpandPaneByTabId', open && expansion ? tab.id : null)
  const closeShortcut = useOptionalShortcutLabel('tab.close')
  const renameShortcut = useOptionalShortcutLabel('tab.rename')
  // Keep the route back from chat even while switching terminals into chat is disabled.
  const showTerminalViewSwitch = canToggleViewMode && isChatView && onToggleViewMode !== undefined

  // Shown only on an orchestration worker the user kept open; returns it to auto-close.
  const onAllowAutoClose = useAllowAutoClose({
    open,
    tabId: tab.id,
    worktreeId: tab.worktreeId,
    sessionId: nativeChat?.sessionId
  })
  const regenerateTitle = useRegenerateTabTitle({
    open,
    closable,
    tabId: tab.id,
    worktreeId: tab.worktreeId,
    executionHostId,
    sessionId: nativeChat?.sessionId
  })
  const regenerateBlockedReason = useWorkspaceMemberReason(
    open && closable && nativeChat ? tab.worktreeId : null
  )

  return (
    <ContextMenuContent animation="none" className="max-w-[calc(100vw-1rem)] whitespace-nowrap">
      <TerminalTabSplitMenuSection
        unifiedTabId={unifiedTabId}
        groupId={groupId}
        tabId={tab.id}
        isActive={isActive}
        onActivate={onActivate}
        splitRightShortcut={splitRightShortcut}
        splitDownShortcut={splitDownShortcut}
        showTerminalSplit={canSplitTerminal}
      />
      {showTerminalViewSwitch ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onToggleViewMode}>
            <SquareTerminal className="size-3.5 shrink-0" />
            {t(
              'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
              'Continue in Terminal'
            )}
          </ContextMenuItem>
        </>
      ) : null}
      {/* Moving a chat to the terminal retires its tab, so a tab that stays open cannot move. */}
      {closable && canContinueInTerminal ? (
        <TabSessionSurfaceSwitchMenuItems
          key={sessionSwitchOpening}
          tab={tab}
          nativeChat={nativeChat}
          leadingSeparator={!showTerminalViewSwitch}
          onComplete={onSessionSwitchComplete}
        />
      ) : null}
      <ContextMenuSeparator />
      {closable && (canPin || isPinned) ? (
        <ContextMenuItem onSelect={onTogglePin}>
          {isPinned ? (
            <PinOff className="size-3.5 shrink-0" />
          ) : (
            <Pin className="size-3.5 shrink-0" />
          )}
          {isPinned
            ? t('auto.components.tab.bar.SortableTabContextMenu.417722e9c2', 'Unpin Tab')
            : t('auto.components.tab.bar.SortableTabContextMenu.60f958ec75', 'Pin Tab')}
        </ContextMenuItem>
      ) : null}
      {open && nativeChat ? (
        <BotChatTabShareMenu
          workspaceId={tab.worktreeId}
          hostId={executionHostId}
          sessionId={nativeChat.sessionId}
        />
      ) : null}
      {onAllowAutoClose ? (
        <ContextMenuItem onSelect={onAllowAutoClose}>
          <Timer className="size-3.5 shrink-0" />
          {t('components.tab.bar.SortableTabContextMenu.allowAutoClose', 'Allow Auto-Close')}
        </ContextMenuItem>
      ) : null}
      {nativeChat ? (
        <ConversationMarkdownMenuItem
          menuKind="context"
          read={() =>
            readStructuredConversationMarkdown(
              structuredAgentSessionTargetForTab(useAppStore.getState(), {
                ...tab,
                executionHostId: nativeChat.executionHostId
              }),
              nativeChat.sessionId
            )
          }
        />
      ) : null}
      <CopyTabIdMenuItem
        menuKind="context"
        reference={{
          unifiedTabId,
          kind: nativeChat ? 'chat' : 'terminal',
          terminalTabId: nativeChat ? null : tab.id,
          orcaSessionId: nativeChat?.sessionId ?? null
        }}
      />
      <ContextMenuSeparator />
      {expansion && (onCloseSplitPane || splitTerminal) ? (
        <PaneExpandMenuItem menuKind="context" expansion={expansion} />
      ) : null}
      <ContextMenuItem onSelect={() => closable && onClose(tab.id)} disabled={!closable}>
        <X className="size-3.5" />
        {t('auto.components.tab.bar.SortableTabContextMenu.89359a36f7', 'Close')}
        {closeShortcut ? <ContextMenuShortcut>{closeShortcut}</ContextMenuShortcut> : null}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCloseOthers(tab.id)} disabled={tabCount <= 1}>
        <CopyX className="size-3.5" />
        {t('auto.components.tab.bar.SortableTabContextMenu.8d16f9cd30', 'Close Others')}
      </ContextMenuItem>
      <CloseSplitPaneMenuItem menuKind="context" onCloseSplitPane={onCloseSplitPane} />
      <ContextMenuSeparator />
      {closable ? (
        <ContextMenuItem blockedReason={renameBlockedReason} onSelect={onRenameOpen}>
          <Pencil className="size-3.5" />
          {t('auto.components.tab.bar.SortableTabContextMenu.2f697b3c31', 'Change Title')}
          {renameShortcut ? <ContextMenuShortcut>{renameShortcut}</ContextMenuShortcut> : null}
        </ContextMenuItem>
      ) : null}
      {closable && regenerateTitle ? (
        <ContextMenuItem
          blockedReason={regenerateBlockedReason}
          disabled={regenerateTitle.disabled}
          onSelect={regenerateTitle.onSelect}
        >
          <RefreshCw
            className={`size-3.5 shrink-0${regenerateTitle.regenerating ? ' motion-safe:animate-spin' : ''}`}
          />
          {regenerateTitle.regenerating
            ? t(
                'components.tab.bar.SortableTabContextMenu.regeneratingTitle',
                'Regenerating Title…'
              )
            : t('components.tab.bar.SortableTabContextMenu.regenerateTitle', 'Regenerate Title')}
        </ContextMenuItem>
      ) : null}
      <TabColorPickerRow
        selectedColor={tab.color}
        onSelectColor={(color) => onSetTabColor(tab.id, color)}
      />
    </ContextMenuContent>
  )
}
