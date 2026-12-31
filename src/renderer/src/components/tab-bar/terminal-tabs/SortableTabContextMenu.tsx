import { useState } from 'react'
import {
  CopyX,
  Palette,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  SquareTerminal,
  Timer,
  X
} from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuContent
} from '@/components/ui/context-menu'
import { normalizeTabColor, resolveEffectiveTabColor } from '#shared/workspace-layout/tab-color'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotHostOffline } from '@/lib/bot-host-views'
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
  renameBlockedReason?: string | null
  onSetTabColor: (tabId: string, color: string | null) => void
  botColorOwner?: { id: string; hostId: ExecutionHostId; name: string }
  botDefaultColor?: string | null
  onSetBotDefaultColor?: (color: string | null) => void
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
  renameBlockedReason,
  onSetTabColor,
  botColorOwner,
  botDefaultColor,
  onSetBotDefaultColor,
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

  const closeShortcut = useOptionalShortcutLabel('tab.close')
  const renameShortcut = useOptionalShortcutLabel('tab.rename')
  const resolvedTabColor = resolveEffectiveTabColor(tab.color, botDefaultColor)
  const [customDraftColor, setCustomDraftColor] = useState<string | null>(null)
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
      {onAllowAutoClose ? (
        <ContextMenuItem onSelect={onAllowAutoClose}>
          <Timer className="size-3.5 shrink-0" />
          {t('components.tab.bar.SortableTabContextMenu.allowAutoClose', 'Allow Auto-Close')}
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
      <TabColorPickerRow
        selectedColor={resolvedTabColor.color ?? null}
        colorSource={resolvedTabColor.source}
        botDefaultColor={botDefaultColor}
        onSelectColor={(color) => {
          setCustomDraftColor(null)
          onSetTabColor(tab.id, color)
        }}
        onCustomDraftColorChange={setCustomDraftColor}
      />
      {botColorOwner && onSetBotDefaultColor ? (
        <BotDefaultTabColorMenuItems
          botColorOwner={botColorOwner}
          botDefaultColor={botDefaultColor}
          candidateColor={customDraftColor ?? resolvedTabColor.color ?? null}
          onSetBotDefaultColor={(color) => {
            setCustomDraftColor(null)
            onSetBotDefaultColor(color)
          }}
        />
      ) : null}
    </ContextMenuContent>
  )
}

function BotDefaultTabColorMenuItems({
  botColorOwner,
  botDefaultColor,
  candidateColor,
  onSetBotDefaultColor
}: {
  botColorOwner: { id: string; hostId: ExecutionHostId; name: string }
  botDefaultColor: string | null | undefined
  candidateColor: string | null
  onSetBotDefaultColor: (color: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(botColorOwner.hostId)
  const normalizedBotDefault = normalizeTabColor(botDefaultColor)
  const normalizedCandidate = normalizeTabColor(candidateColor)
  const hasBotDefault = normalizedBotDefault !== null
  const canUseForAllChats =
    normalizedCandidate !== null && normalizedCandidate !== normalizedBotDefault

  return (
    <>
      <ContextMenuSeparator />
      {canUseForAllChats || !hasBotDefault ? (
        <ContextMenuItem
          disabled={offline || !canUseForAllChats}
          onSelect={() => {
            if (normalizedCandidate) {
              onSetBotDefaultColor(normalizedCandidate)
            }
          }}
        >
          <Palette className="size-3.5 shrink-0" />
          <span className="max-w-52 truncate">
            {t(
              'components.tab.bar.SortableTabContextMenu.useForAllBotChats',
              'Use for all chats of {{name}}',
              { name: botColorOwner.name }
            )}
          </span>
        </ContextMenuItem>
      ) : null}
      {hasBotDefault ? (
        <ContextMenuItem disabled={offline} onSelect={() => onSetBotDefaultColor(null)}>
          <RotateCcw className="size-3.5 shrink-0" />
          <span className="max-w-52 truncate">
            {t(
              'components.tab.bar.SortableTabContextMenu.clearBotDefault',
              'Clear default for {{name}}',
              { name: botColorOwner.name }
            )}
          </span>
        </ContextMenuItem>
      ) : null}
    </>
  )
}
