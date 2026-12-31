import { useEffect, type RefObject } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { isViewOnlyBotPageOpen } from '@/lib/view-only-bot-page'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isEventTargetInsideFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

/** Claim Find inside this PDF or through its focused group, excluding other text fields and split/window surfaces. */
function pdfViewerOwnsFind(
  root: HTMLElement | null,
  target: EventTarget | null,
  ownsCommands: boolean
): boolean {
  if (!root || !(target instanceof Node)) {
    return false
  }
  if (root.contains(target)) {
    return true
  }
  if (!ownsCommands || isModalBackdropShown()) {
    return false
  }
  const inFloatingPanel = isEventTargetInsideFloatingWorkspacePanel(root)
  // The floating panel has its own focused group: each window surface answers only its own keys.
  return (
    !isEditableTarget(target instanceof Element ? target : null) &&
    isEventTargetInsideFloatingWorkspacePanel(target) === inFloatingPanel &&
    (inFloatingPanel || !isViewOnlyBotPageOpen())
  )
}

export function usePdfViewerFindShortcut({
  rootRef,
  ownsCommands,
  keybindings,
  openFind
}: {
  rootRef: RefObject<HTMLElement | null>
  ownsCommands: boolean
  keybindings: KeybindingOverrides | undefined
  openFind: () => void
}): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!keybindingMatchesAction('editor.find', e, getShortcutPlatform(), keybindings)) {
        return
      }
      // Hidden workspaces and other splits retain PDFs; only the current surface may claim Find.
      if (!pdfViewerOwnsFind(rootRef.current, e.target, ownsCommands)) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      openFind()
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [keybindings, openFind, ownsCommands, rootRef])
}
