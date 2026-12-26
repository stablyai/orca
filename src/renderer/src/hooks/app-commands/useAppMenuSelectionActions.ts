import { useEffect } from 'react'
import {
  installReadingAreaSelectAll,
  selectAllInReadingArea
} from '@/lib/app-commands/reading-area-select-all'
import { runFocusedRichTextMenuAction } from '@/lib/app-commands/rich-text-app-menu-action'
import {
  dispatchAppMenuSelectionAction,
  type AppMenuSelectionAction
} from '@/lib/app-commands/app-menu-selection-actions'

export function useAppMenuSelectionActions(): void {
  useEffect(installReadingAreaSelectAll, [])
  useEffect(() => {
    return window.api.ui.onAppMenuSelectionAction((action: AppMenuSelectionAction) => {
      if (
        !dispatchAppMenuSelectionAction(action) &&
        !runFocusedRichTextMenuAction(action) &&
        !(action === 'select-all' && selectAllInReadingArea())
      ) {
        window.api.ui.performNativeSelectionAction(action)
      }
    })
  }, [])
}
