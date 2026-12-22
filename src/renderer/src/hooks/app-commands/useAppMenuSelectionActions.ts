import { useEffect } from 'react'
import {
  dispatchAppMenuSelectionAction,
  type AppMenuSelectionAction
} from '@/lib/app-commands/app-menu-selection-actions'

export function useAppMenuSelectionActions(): void {
  useEffect(() => {
    return window.api.ui.onAppMenuSelectionAction((action: AppMenuSelectionAction) => {
      if (!dispatchAppMenuSelectionAction(action)) {
        void window.api.ui.performNativeSelectionAction(action, 'native-only')
      }
    })
  }, [])
}
