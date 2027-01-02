import { Fragment } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import { paneControl, PaneControlItem as MenuItem } from '@/components/pane-header/PaneActionButton'
import type { PaneHeaderAction } from '@/components/pane-header/PaneHeaderButtons'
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

type ChatPaneProps = { worktreeId: string; groupId: string; tabId: string; lockedHome: boolean }
export function useChatPaneMoves({
  worktreeId,
  groupId,
  tabId,
  lockedHome
}: ChatPaneProps): PaneHeaderAction[] {
  const t = useTranslate()
  const layout = useAppStoreEntry('layoutByWorktree', worktreeId)
  const expanded = useExpandedTabGroup(worktreeId) === groupId
  if (layout?.type !== 'split') {
    return []
  }
  const run = (command: 'moveEarlier' | 'moveLater') => () => {
    if (runChatPaneCommand(worktreeId, groupId, tabId, command)) {
      requestNativeChatComposerFocus(tabId)
    }
  }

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
  const moves: PaneHeaderAction[] = []
  if (before) {
    moves.push(
      paneControl('move_earlier', {
        focusAfterMenu: 'preserve',
        binding: 'chat.moveEarlier',
        label: moveLabel(before.direction),
        icon: arrows[before.direction],
        run: run('moveEarlier')
      })
    )
  }
  if (after) {
    moves.push(
      paneControl('move_later', {
        focusAfterMenu: 'preserve',
        binding: 'chat.moveLater',
        label: moveLabel(after.direction),
        icon: arrows[after.direction],
        run: run('moveLater')
      })
    )
  }
  return moves
}

export function ChatPaneControls(props: ChatPaneProps & { showFocus: boolean }) {
  const t = useTranslate()
  const moves = useChatPaneMoves(props)
  const run = (command: ChatPaneCommand) => () => {
    runChatPaneCommand(props.worktreeId, props.groupId, props.tabId, command)
  }
  return (
    <>
      {moves.map((move) => (
        <Fragment key={move.id}>{move.render(true)}</Fragment>
      ))}
      {props.showFocus && (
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
