import type { ReactElement } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import { PaneActionButton } from '@/components/pane-header/PaneActionButton'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useExpandedTabGroup } from '@/components/tab-group/expanded-tab-group'
import { isTabUnplacedByServerFrames } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import {
  chatPaneNeighbor,
  runChatPaneCommand,
  type ChatPaneCommand
} from '../routing/chat-pane-navigation'

const arrows = { left: <ArrowLeft />, right: <ArrowRight />, up: <ArrowUp />, down: <ArrowDown /> }

type Control = { label: string; icon: ReactElement; binding: KeybindingActionId; run: () => void }

function MenuItem({ label, icon, binding, run }: Control) {
  const shortcut = useOptionalShortcutLabel(binding)
  return (
    <DropdownMenuItem onSelect={run}>
      {icon}
      {label}
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </DropdownMenuItem>
  )
}

export function ChatPaneControls({
  worktreeId,
  groupId,
  tabId,
  lockedHome,
  showFocus = false,
  menu = false
}: {
  worktreeId: string
  groupId: string
  tabId: string
  lockedHome: boolean
  showFocus?: boolean
  menu?: boolean
}) {
  const t = useTranslate()
  const layout = useAppStoreEntry('layoutByWorktree', worktreeId)
  const expanded = useExpandedTabGroup(worktreeId) === groupId
  if (layout?.type !== 'split') {
    return null
  }
  const run = (command: ChatPaneCommand) => () => {
    if (
      runChatPaneCommand(worktreeId, groupId, tabId, command) &&
      command !== 'next' &&
      command !== 'previous'
    ) {
      requestNativeChatComposerFocus(tabId)
    }
  }
  const Item = menu ? MenuItem : PaneActionButton
  const movable = !expanded && !lockedHome && !isTabUnplacedByServerFrames(worktreeId, tabId)
  const moveLabel = (direction: keyof typeof arrows) => {
    switch (direction) {
      case 'left':
        return t('nativeChat.moveLeft', 'Move chat left')
      case 'right':
        return t('nativeChat.moveRight', 'Move chat right')
      case 'up':
        return t('nativeChat.moveUp', 'Move chat up')
      case 'down':
        return t('nativeChat.moveDown', 'Move chat down')
    }
  }
  const before = movable && chatPaneNeighbor(layout, groupId, false)
  const after = movable && chatPaneNeighbor(layout, groupId, true)
  return (
    <>
      {before && (
        <Item
          binding="chat.moveEarlier"
          label={moveLabel(before.direction)}
          icon={arrows[before.direction]}
          run={run('moveEarlier')}
        />
      )}
      {after && (
        <Item
          binding="chat.moveLater"
          label={moveLabel(after.direction)}
          icon={arrows[after.direction]}
          run={run('moveLater')}
        />
      )}
      {showFocus && (
        <>
          <MenuItem
            binding="terminal.focusPreviousPane"
            label={t('keybindings.title.terminalFocusPreviousPane', 'Focus previous pane')}
            icon={arrows.left}
            run={run('previous')}
          />
          <MenuItem
            binding="terminal.focusNextPane"
            label={t('keybindings.title.terminalFocusNextPane', 'Focus next pane')}
            icon={arrows.right}
            run={run('next')}
          />
        </>
      )}
    </>
  )
}
