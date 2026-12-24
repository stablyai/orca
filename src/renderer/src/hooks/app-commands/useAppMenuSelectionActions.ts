import { useEffect } from 'react'
import { runFocusedAppMenuEditorCommand } from '@/components/editor/commands/app-menu-editor-commands'
import { routeAppMenuEditAction } from '@/lib/app-commands/app-menu-edit-route'
import { dispatchAppMenuSelectionAction } from '@/lib/app-commands/app-menu-selection-actions'

export function useAppMenuSelectionActions(): void {
  useEffect(() => {
    return window.api.ui.onAppMenuSelectionAction((action) => {
      routeAppMenuEditAction(action, {
        runEditorCommand: runFocusedAppMenuEditorCommand,
        dispatchSelection: dispatchAppMenuSelectionAction,
        performNative: (nativeAction) => {
          void window.api.ui.performNativeSelectionAction(nativeAction)
        }
      })
    })
  }, [])
}
