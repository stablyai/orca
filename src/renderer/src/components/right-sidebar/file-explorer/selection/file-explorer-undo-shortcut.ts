import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'
import {
  fileExplorerHasRedo,
  fileExplorerHasUndo,
  redoFileExplorer,
  undoFileExplorer
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import {
  awaitUndoAfterFileOperation,
  isFirstPressAfterFileOperation
} from '../mutations/undo-after-file-operation'

type UndoShortcut = {
  event: KeyboardEvent
  platform: NodeJS.Platform
  keybindings: KeybindingOverrides | undefined
}

/** Undo and Redo while the explorer has the focus. */
export function tryHandleFileExplorerUndoShortcut({
  event,
  platform,
  keybindings
}: UndoShortcut): boolean {
  const wantUndo =
    keybindingMatchesAction('fileExplorer.undo', event, platform, keybindings) &&
    fileExplorerHasUndo()
  const wantRedo =
    keybindingMatchesAction('fileExplorer.redo', event, platform, keybindings) &&
    fileExplorerHasRedo()
  if (!wantUndo && !wantRedo) {
    return false
  }
  event.preventDefault()
  awaitUndoAfterFileOperation()
  const run = wantRedo ? redoFileExplorer() : undoFileExplorer()
  void run.catch((err: unknown) => {
    toast.error(
      readIpcErrorDetail(err) ??
        translate(
          'auto.components.right.sidebar.useFileExplorerKeys.8adb953095',
          'Operation failed'
        )
    )
  })
  return true
}

/** The same right after a file operation, wherever closing the file's tab moved the focus. */
export function tryHandleUndoAfterFileOperation(shortcut: UndoShortcut): boolean {
  const { event, platform, keybindings } = shortcut
  if (
    !isFirstPressAfterFileOperation(event) ||
    (!tryHandleFileExplorerUndoShortcut(shortcut) &&
      !keybindingMatchesAction('fileExplorer.undo', event, platform, keybindings))
  ) {
    return false
  }
  // Even with nothing left to undo, this press must not suspend a program or undo text.
  event.preventDefault()
  event.stopPropagation()
  return true
}
