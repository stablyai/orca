import { useEffect, useEffectEvent, type RefObject } from 'react'
import { isEventTargetInsideFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { useAppStore } from '@/store'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { getEditorHeaderCopyState } from './header/editor-header'

export type EditorCopyPathKind = 'path' | 'relativePath'

export function isCombinedDiffFile(file: OpenFile): boolean {
  return (
    file.mode === 'diff' &&
    (file.diffSource === 'combined-all' ||
      file.diffSource === 'combined-uncommitted' ||
      file.diffSource === 'combined-branch' ||
      file.diffSource === 'combined-commit')
  )
}

export function getEditorCopyPathText(file: OpenFile, kind: EditorCopyPathKind): string | null {
  if (isVirtualEditorFile(file) || isCombinedDiffFile(file)) {
    return null
  }
  if (kind === 'relativePath') {
    if (file.mode === 'conflict-review' || !file.relativePath) {
      return null
    }
    return file.relativePath
  }
  return getEditorHeaderCopyState(file).copyText
}

function isEditorDocumentTextSurface(element: Element): boolean {
  if (
    element.closest('.monaco-editor') !== null &&
    element.closest('.find-widget, .zone-widget, .view-zones') === null &&
    (element.matches('textarea.inputarea') || element.closest('.native-edit-context') !== null)
  ) {
    return true
  }
  return (
    element.closest('.ProseMirror') !== null && element.closest('input, textarea, select') === null
  )
}

export function isEditorAuxiliaryEditableTarget(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  if (!element) {
    return false
  }
  if (element.closest('[data-editor-header-rename-input]') !== null) {
    return true
  }
  if (!isEditableTarget(element)) {
    return false
  }
  return !isEditorDocumentTextSurface(element)
}

export function editorPanelOwnsCopyPathShortcut({
  root,
  target,
  isVisible,
  ownsCommands,
  activeView
}: {
  root: HTMLElement | null
  target: EventTarget | null
  isVisible: boolean
  ownsCommands: boolean
  activeView: AppState['activeView']
}): boolean {
  if (!isVisible || !root) {
    return false
  }
  const inFloatingPanel = isEventTargetInsideFloatingWorkspacePanel(root)
  if (!inFloatingPanel && activeView !== 'terminal') {
    return false
  }
  if (target instanceof Node && root.contains(target)) {
    return !isEditorAuxiliaryEditableTarget(target)
  }
  if (target instanceof Element) {
    const panelGroupId = root
      .closest('[data-tab-group-body-id]')
      ?.getAttribute('data-tab-group-body-id')
    const targetStripId = target
      .closest('[data-tab-group-strip-id]')
      ?.getAttribute('data-tab-group-strip-id')
    if (panelGroupId && targetStripId === panelGroupId) {
      return !isEditableTarget(target)
    }
  }
  if (target === document.body || target === document.documentElement || target === window) {
    return ownsCommands && !inFloatingPanel
  }
  return false
}

export function useEditorCopyPathShortcuts({
  activeFile,
  panelRef,
  isVisible,
  ownsCommands,
  onCopyPath,
  onCopyRelativePath
}: {
  activeFile: OpenFile | null
  panelRef: RefObject<HTMLDivElement | null>
  isVisible: boolean
  ownsCommands: boolean
  onCopyPath: () => void
  onCopyRelativePath: () => void
}): void {
  const handleKeyDownEvent = useEffectEvent((event: KeyboardEvent): void => {
    if (!activeFile || event.defaultPrevented || event.isComposing) {
      return
    }
    if (
      event.target instanceof Element &&
      event.target.closest('[data-shortcut-recorder-active]') !== null
    ) {
      return
    }
    const { keybindings, activeView } = useAppStore.getState()
    const platform = getShortcutPlatform()
    let matchedKind: EditorCopyPathKind | null = null
    if (keybindingMatchesAction('editor.copyRelativePath', event, platform, keybindings)) {
      matchedKind = 'relativePath'
    } else if (keybindingMatchesAction('editor.copyPath', event, platform, keybindings)) {
      matchedKind = 'path'
    }
    if (!matchedKind || isModalBackdropShown()) {
      return
    }
    if (
      !editorPanelOwnsCopyPathShortcut({
        root: panelRef.current,
        target: event.target,
        isVisible,
        ownsCommands,
        activeView
      })
    ) {
      return
    }
    if (getEditorCopyPathText(activeFile, matchedKind) === null) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) {
      return
    }
    if (matchedKind === 'relativePath') {
      onCopyRelativePath()
    } else {
      onCopyPath()
    }
  })

  const enabled = isVisible && activeFile !== null
  useEffect(() => {
    if (!enabled) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => handleKeyDownEvent(event)
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [enabled])
}
