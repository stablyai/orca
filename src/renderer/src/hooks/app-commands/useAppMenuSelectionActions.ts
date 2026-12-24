import { useEffect } from 'react'
import { runFocusedRichTextMenuAction } from '@/lib/app-commands/rich-text-app-menu-action'
import {
  dispatchAppMenuSelectionAction,
  type AppMenuSelectionAction
} from '@/lib/app-commands/app-menu-selection-actions'

export function useAppMenuSelectionActions(): void {
  useEffect(() => {
    return window.api.ui.onAppMenuSelectionAction((action: AppMenuSelectionAction) => {
      if (!dispatchAppMenuSelectionAction(action) && !runFocusedRichTextMenuAction(action)) {
        window.api.ui.performNativeSelectionAction(action)
      }
    })
  }, [])
}
