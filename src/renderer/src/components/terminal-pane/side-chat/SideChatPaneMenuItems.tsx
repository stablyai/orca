import { useMemo } from 'react'
import { CornerUpLeft, MessageSquarePlus, MessageSquareQuote } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import type { SideChatMenuActions } from './side-chat-actions'

/** The pane menu's side-chat rows; they mount only while the menu is open, so the pane under it is resolved per opening. */
export function SideChatPaneMenuItems({
  sideChat,
  keybindings
}: {
  sideChat: SideChatMenuActions
  keybindings: KeybindingOverrides
}): React.JSX.Element | null {
  const t = useTranslate()
  const mode = sideChat.sideChatMode()
  const shortcut = useMemo(
    () => formatOptionalPrimaryShortcutLabel('terminal.toggleSideChat', keybindings),
    [keybindings]
  )
  const shortcutLabel = shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null
  if (mode === 'return') {
    return (
      <DropdownMenuItem onSelect={sideChat.onToggleSideChat}>
        <CornerUpLeft />
        {t('components.sideChat.returnToMain', 'Back to Main Chat')}
        {shortcutLabel}
      </DropdownMenuItem>
    )
  }
  if (mode !== 'open') {
    return null
  }
  return (
    <>
      <DropdownMenuItem onSelect={sideChat.onToggleSideChat}>
        <MessageSquarePlus />
        {t('components.sideChat.open', 'Open Side Chat')}
        {shortcutLabel}
      </DropdownMenuItem>
      {sideChat.menuPaneHasSelection() ? (
        <DropdownMenuItem onSelect={sideChat.onAskInSideChat}>
          <MessageSquareQuote />
          {t('components.sideChat.askSelection', 'Ask in Side Chat')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
