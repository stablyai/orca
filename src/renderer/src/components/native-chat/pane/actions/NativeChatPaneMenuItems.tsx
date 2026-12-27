import { Maximize2, Minimize2, Rows2, PanelsTopLeft, Columns2, X } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { CopyIdSubmenu } from '@/components/terminal-pane/clipboard/CopyIdSubmenu'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatContextMenuActions } from './use-native-chat-context-menu'

export function NativeChatPaneMenuItems({
  actions,
  splitShortcutLabels
}: {
  actions: Omit<NativeChatContextMenuActions, 'onPaste'>
  splitShortcutLabels?: { right: string; down: string }
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={actions.onSplitRight}>
        <Columns2 />
        {t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Pane Right')}
        {splitShortcutLabels ? (
          <DropdownMenuShortcut>{splitShortcutLabels.right}</DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={actions.onSplitDown}>
        <Rows2 />
        {t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Pane Down')}
        {splitShortcutLabels ? (
          <DropdownMenuShortcut>{splitShortcutLabels.down}</DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
      {actions.canEqualizePaneSizes ? (
        <DropdownMenuItem onSelect={actions.onEqualizePaneSizes}>
          <PanelsTopLeft />
          {t('auto.components.terminal.pane.TerminalContextMenu.06c2b0f043', 'Equalize Panes')}
        </DropdownMenuItem>
      ) : null}
      {actions.canExpandPane ? (
        <DropdownMenuItem onSelect={actions.onToggleExpand}>
          {actions.isPaneExpanded ? <Minimize2 /> : <Maximize2 />}
          {actions.isPaneExpanded
            ? t('auto.components.terminal.pane.TerminalContextMenu.df766809e0', 'Collapse Pane')
            : t('auto.components.terminal.pane.TerminalContextMenu.925f49f210', 'Expand Pane')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <CopyIdSubmenu>
        {actions.canCopyAgentSessionId ? (
          <DropdownMenuItem onSelect={actions.onCopyAgentSessionId}>
            {t('components.terminalPane.TerminalContextMenu.copySessionId', 'Copy Session ID')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={actions.onCopyTerminalId}>
          {t(
            'auto.components.terminal.pane.TerminalContextMenu.copyTerminalId',
            'Copy Terminal ID'
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={actions.onCopyPaneId}>
          {t('auto.components.terminal.pane.TerminalContextMenu.2cf85a6a55', 'Copy Pane ID')}
        </DropdownMenuItem>
      </CopyIdSubmenu>
      {actions.canClosePane ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={actions.onClosePane}>
            <X />
            {t('auto.components.terminal.pane.TerminalContextMenu.8c17d6786d', 'Close Pane')}
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  )
}
