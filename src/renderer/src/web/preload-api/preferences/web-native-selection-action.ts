import type { AppMenuEditAction } from '../../../../../shared/menu/app-menu-edit-action'

export async function performWebNativeSelectionAction(action: AppMenuEditAction): Promise<boolean> {
  const command =
    action === 'copy'
      ? 'copy'
      : action === 'undo'
        ? 'undo'
        : action === 'redo'
          ? 'redo'
          : 'selectAll'
  try {
    return document.execCommand?.(command) === true
  } catch {
    return false
  }
}
