import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
import type { ToastContent } from './toast-content'

/** Reads a toast out. In a page only the shell reaches VoiceOver; where it can't speak, the toast's live region is read. */
export function useToastAnnouncer(): (toast: ToastContent) => void {
  const announce = useAccessibilityAnnouncer()
  const announceRef = useRef(announce)
  useLayoutEffect(() => {
    announceRef.current = announce
  })
  return useCallback(({ message, action, spoken }: ToastContent) => {
    if (!spoken) {
      void announceRef.current(action ? `${message}. ${action.label}` : message)
    }
  }, [])
}
