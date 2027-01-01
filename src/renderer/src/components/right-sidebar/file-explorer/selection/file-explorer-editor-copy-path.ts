import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingOverrides } from '#shared/keybindings/types'

const EDITOR_TEXT_SURFACE =
  '.monaco-editor :is(.native-edit-context, textarea.inputarea), .rich-markdown-editor[contenteditable="true"]'

function findSelectedFileInEditor(
  target: EventTarget | null,
  worktreeId: string,
  selectedPaths: ReadonlySet<string>
): OpenFile | undefined {
  const pane =
    target instanceof Element && target.matches(EDITOR_TEXT_SURFACE)
      ? target.closest<HTMLElement>('[data-tab-group-body-id]')
      : null
  if (!pane || pane.dataset.worktreeId !== worktreeId || selectedPaths.size !== 1) {
    return undefined
  }
  const state = useAppStore.getState()
  const tab = state.getActiveTab(worktreeId)
  if (!tab || tab.groupId !== pane.dataset.tabGroupBodyId) {
    return undefined
  }
  return state.openFiles.find(
    (file) =>
      file.id === tab.entityId &&
      file.mode === 'edit' &&
      file.worktreeId === worktreeId &&
      selectedPaths.has(file.filePath)
  )
}

/** Clicking a file moves focus to its editor, so Copy Path must still work there for that file. */
export function tryHandleEditorCopyPathShortcut(args: {
  event: KeyboardEvent
  platform: NodeJS.Platform
  keybindings: KeybindingOverrides
  activeWorktreeId: string | null
  selectedPaths: ReadonlySet<string>
}): boolean {
  const { event, platform, keybindings, activeWorktreeId, selectedPaths } = args
  if (
    !activeWorktreeId ||
    !(event.altKey || event.ctrlKey || event.metaKey) ||
    isImeOwnedKeyboardEvent(event) ||
    // Only the default chord: a custom one can be a key the editor needs, like Ctrl+C.
    !keybindingMatchesAction('fileExplorer.copyPath', event, platform) ||
    !keybindingMatchesAction('fileExplorer.copyPath', event, platform, keybindings) ||
    keybindingMatchesAction('editor.copyContext', event, platform, keybindings)
  ) {
    return false
  }
  const file = findSelectedFileInEditor(event.target, activeWorktreeId, selectedPaths)
  if (!file || hasVisibleOverlay({ ignoreDismissed: true })) {
    return false
  }
  event.preventDefault()
  if (!event.repeat) {
    const owner = getOpenFileRevealOwner(useAppStore.getState(), file)
    void copyPathText(formatClipboardFilePath(file.filePath, owner))
  }
  return true
}
