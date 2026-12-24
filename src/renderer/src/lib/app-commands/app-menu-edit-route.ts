import type { AppMenuEditAction } from '../../../../shared/menu/app-menu-edit-action'
import type { AppMenuSelectionAction } from './app-menu-selection-actions'

export function routeAppMenuEditAction(
  action: AppMenuEditAction,
  handlers: {
    runEditorCommand: (command: 'undo' | 'redo' | 'select-all') => boolean
    dispatchSelection: (action: AppMenuSelectionAction) => boolean
    performNative: (action: AppMenuEditAction) => void
  }
): void {
  if (action === 'undo' || action === 'redo') {
    if (!handlers.runEditorCommand(action)) {
      handlers.performNative(action)
    }
    return
  }
  if (action === 'select-all' && handlers.runEditorCommand('select-all')) {
    return
  }
  if (!handlers.dispatchSelection(action)) {
    handlers.performNative(action)
  }
}
