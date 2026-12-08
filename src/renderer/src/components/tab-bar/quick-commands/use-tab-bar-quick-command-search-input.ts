import { useCallback, type KeyboardEvent, type RefObject } from 'react'

import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  isShortcutLetterKey,
  type ShortcutLetter
} from '../../../../../shared/keybindings/input-key-identities'
import { isSelectAllShortcut } from '@/lib/text-input/focus/editable-target'

type SearchInputOptions<TCommand> = {
  commandListRef: RefObject<HTMLDivElement | null>
  commandValue: string
  filteredCommands: readonly TCommand[]
  getCommandId: (command: TCommand) => string
  onCommandValueChange: (commandId: string) => void
  onRun: (command: TCommand) => void
  selectedCommand: TCommand | null
}

export function useTabBarQuickCommandSearchInput<TCommand>({
  commandListRef,
  commandValue,
  filteredCommands,
  getCommandId,
  onCommandValueChange,
  onRun,
  selectedCommand
}: SearchInputOptions<TCommand>): {
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
} {
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (isSelectAllShortcut(event)) {
        event.stopPropagation()
        return
      }
      if (isCommandInputCaretKey(event)) {
        return
      }
      if (event.key === 'Enter' && selectedCommand) {
        event.preventDefault()
        event.stopPropagation()
        onRun(selectedCommand)
        return
      }
      const platform = getShortcutPlatform()
      // Case-sensitive like the Latin check before it: Ctrl+Shift and Caps Lock letters pass through.
      const isCtrlLetter = (letter: ShortcutLetter): boolean =>
        event.ctrlKey &&
        !event.shiftKey &&
        isShortcutLetterKey(event, letter, platform, { caseSensitive: true })
      const moveDown = event.key === 'ArrowDown' || isCtrlLetter('n') || isCtrlLetter('j')
      const moveUp = event.key === 'ArrowUp' || isCtrlLetter('p') || isCtrlLetter('k')
      if (
        (moveDown || moveUp || event.key === 'Home' || event.key === 'End') &&
        filteredCommands.length > 0
      ) {
        event.preventDefault()
        event.stopPropagation()
        const currentIndex = filteredCommands.findIndex(
          (command) => getCommandId(command) === commandValue
        )
        const startIndex = Math.max(currentIndex, 0)
        const direction = moveDown ? 1 : -1
        const nextIndex =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? filteredCommands.length - 1
              : (startIndex + direction + filteredCommands.length) % filteredCommands.length
        onCommandValueChange(getCommandId(filteredCommands[nextIndex]))
        requestAnimationFrame(() => {
          commandListRef.current
            ?.querySelector('[role="option"][aria-selected="true"]')
            ?.scrollIntoView({ block: 'nearest' })
        })
        return
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.stopPropagation()
      }
    },
    [
      commandListRef,
      commandValue,
      filteredCommands,
      getCommandId,
      onCommandValueChange,
      onRun,
      selectedCommand
    ]
  )

  return {
    onKeyDown
  }
}
