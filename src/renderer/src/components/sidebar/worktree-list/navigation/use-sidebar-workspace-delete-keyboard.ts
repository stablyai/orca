import { useCallback, useState } from 'react'
import type React from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { WorktreeContextMenuDeleteIntent } from '../../workspace-actions/context-menu/worktree-context-menu-delete-intent'

export function useSidebarWorkspaceDeleteKeyboard({
  keybindings,
  resolveDeleteIntent,
  deleteSelection
}: {
  keybindings: KeybindingOverrides
  resolveDeleteIntent: () => WorktreeContextMenuDeleteIntent | null
  deleteSelection: (intent: WorktreeContextMenuDeleteIntent) => void
}) {
  const [{ readKeyDown, readKeyUp, reset: resetDeleteGesture }] = useState(
    createKeyboardDoubleTapReader
  )
  const handleDeleteKeyDown = useCallback(
    (e: React.KeyboardEvent): boolean => {
      const detected = readKeyDown(e.nativeEvent)
      if (
        !keybindingMatchesAction(
          'workspace.delete',
          detected ? { doubleTapModifier: detected.modifier } : e,
          getShortcutPlatform(),
          keybindings
        )
      ) {
        return false
      }
      if (e.repeat) {
        e.preventDefault()
        e.stopPropagation()
        return true
      }
      const intent = resolveDeleteIntent()
      if (intent) {
        e.preventDefault()
        e.stopPropagation()
        deleteSelection(intent)
      }
      return true
    },
    [readKeyDown, keybindings, resolveDeleteIntent, deleteSelection]
  )
  const handleContainerKeyUp = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) {
        resetDeleteGesture()
        return
      }
      readKeyUp(e.nativeEvent)
    },
    [readKeyUp, resetDeleteGesture]
  )
  return { handleDeleteKeyDown, handleContainerKeyUp, resetDeleteGesture }
}
