import { CopyX, ExternalLink, Pencil, Pin, PinOff, SquareTerminal, Timer, X } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuContent
} from '@/components/ui/context-menu'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '../../../store/index'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { formatShortcutLabel, useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { TerminalTabSplitMenuSection } from '../pane-actions/TerminalTabSplitMenuSection'
import { TabSessionSurfaceSwitchMenuItems } from '../session-actions/TabSessionSurfaceSwitchMenuItems'
import type { NativeChatTabSession } from '../session-actions/tab-session-history-switch'
import { CopyTabIdMenuItem } from '../pane-actions/CopyTabIdMenuItem'
import { useAllowAutoClose } from './use-allow-auto-close'
import { CloseSplitPaneMenuItem } from '../pane-actions/CloseSplitPaneMenuItem'
import { TabColorPickerRow } from './TabColorPickerRow'

type SortableTabContextMenuProps = {
  tab: Pick<TerminalTab, 'id' | 'worktreeId' | 'color'>
  unifiedTabId: string
  groupId: string
  isActive: boolean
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
  onSetTabColor: (tabId: string, color: string | null) => void
  onTogglePin: () => void
  /** Only terminal-backed agent tabs can switch view; structured chats have no terminal beneath them. */
  canToggleViewMode?: boolean
  /** Select the destination label/icon from the tab’s current chat/terminal view. */
  isChatView?: boolean
  onToggleViewMode?: () => void
  canSplitTerminal?: boolean
  nativeChat?: NativeChatTabSession
  onPopOut?: () => void
}

export function SortableTabContextMenu({
  tab,
  unifiedTabId,
  groupId,
  isActive,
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
  onSetTabColor,
  onTogglePin,
  canToggleViewMode = false,
  isChatView = false,
  onToggleViewMode,
  canSplitTerminal = true,
  nativeChat,
  onPopOut
}: SortableTabContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStore((state) => state.keybindings)
  const canClose = closable && !isPinned
  const splitRightShortcut = formatShortcutLabel('terminal.splitRight', keybindings)
  const splitDownShortcut = formatShortcutLabel('terminal.splitDown', keybindings)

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
              'Continue in terminal'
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
      {onAllowAutoClose ? (
        <ContextMenuItem onSelect={onAllowAutoClose}>
          <Timer className="size-3.5 shrink-0" />
          {t('components.tab.bar.SortableTabContextMenu.allowAutoClose', 'Allow Auto-Close')}
        </ContextMenuItem>
      ) : null}
      {(onPopOut || window.api?.tabPopout) && (Boolean(onPopOut) || Boolean(nativeChat) || !tab.id.startsWith('room-')) ? (
        <ContextMenuItem
          onSelect={() => {
            if (onPopOut) {
              onPopOut()
              return
            }
            const state = useAppStore.getState()
            const unified = state.unifiedTabsByWorktree[tab.worktreeId]?.find(
              (candidate) => candidate.id === unifiedTabId
            )
            if (unified?.type !== 'terminal' && unified?.type !== 'agent-session' && !nativeChat) {
              return
            }
            const executionHostId = unified
              ? (structuredAgentSessionOwnerForTab(state, unified) ?? undefined)
              : undefined
            const termTab = !nativeChat
              ? state.tabsByWorktree[tab.worktreeId]?.find(
                  (candidate) => candidate.id === tab.id || candidate.id === unified?.entityId
                )
              : undefined
            const ptyId = termTab?.ptyId ?? undefined
            if (!nativeChat && !ptyId) {
              return
            }
            void window.api?.tabPopout?.open({
              tabId: unifiedTabId,
              worktreeId: tab.worktreeId,
              title: unified?.label || (nativeChat ? 'Agent Chat' : 'Terminal'),
              kind: nativeChat ? 'chat' : 'terminal',
              ...(nativeChat?.agent
                ? { agent: nativeChat.agent }
                : unified?.agentSessionAgent
                  ? { agent: unified.agentSessionAgent }
                  : {}),
              ...(executionHostId ? { executionHostId } : {}),
              ...(nativeChat?.sessionId ? { sessionId: nativeChat.sessionId } : {}),
              ...(ptyId ? { ptyId } : {})
            })
          }}
        >
          <ExternalLink className="size-3.5 shrink-0" />
          {t('components.tab.bar.SortableTabContextMenu.popOutTab', 'Pop out tab')}
        </ContextMenuItem>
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
      <ContextMenuItem onSelect={() => canClose && onClose(tab.id)} disabled={!canClose}>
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
        <ContextMenuItem onSelect={onRenameOpen}>
          <Pencil className="size-3.5" />
          {t('auto.components.tab.bar.SortableTabContextMenu.2f697b3c31', 'Change Title')}
          {renameShortcut ? <ContextMenuShortcut>{renameShortcut}</ContextMenuShortcut> : null}
        </ContextMenuItem>
      ) : null}
      <TabColorPickerRow
        selectedColor={tab.color}
        onSelectColor={(color) => onSetTabColor(tab.id, color)}
      />
    </ContextMenuContent>
  )
}
