import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { useStatusAnnouncement } from './use-status-announcement'

/** If the action finishes after its surface closes, the confirmation still needs a home. */
export function useInlineSuccess() {
  const statusRef = useRef<HTMLSpanElement>(null)
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    4000,
    'block text-xs text-status-success',
    statusRef
  )
  const confirm = useCallback(
    (message: string) => {
      const region = statusRef.current
      // A select temporarily sets aria-hidden on its still-visible dialog.
      if (region?.isConnected && !region.closest('[inert], [hidden]')) {
        announce(message)
      } else {
        toast.success(message)
      }
    },
    [announce]
  )
  return { confirm, clear, statusRegion }
}
