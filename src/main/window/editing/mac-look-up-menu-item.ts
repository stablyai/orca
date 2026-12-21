import { formatLookUpSelectionLabel } from '../../../shared/text/look-up-selection-label'
import { translateMain } from '../../i18n/main-i18n'

/** macOS-only native Dictionary lookup item for a non-empty selection. */
export function macLookUpMenuItem(
  selectionText: string,
  webContents: Pick<Electron.WebContents, 'showDefinitionForSelection'>
): Electron.MenuItemConstructorOptions | null {
  if (process.platform !== 'darwin') {
    return null
  }
  const labelText = formatLookUpSelectionLabel(selectionText)
  if (!labelText) {
    return null
  }
  return {
    label: translateMain('menu.lookUpSelection', 'Look Up “{{text}}”', { text: labelText }),
    click: () => webContents.showDefinitionForSelection()
  }
}
