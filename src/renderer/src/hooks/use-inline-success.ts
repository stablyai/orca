import { useCallback } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from './useMountedRef'
import { useStatusAnnouncement } from './use-status-announcement'

/** If the action finishes after its surface closes, the confirmation still needs a home. */
export function useInlineSuccess() {
  const mounted = useMountedRef()
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    4000,
    'block text-xs text-status-success'
  )
  const confirm = useCallback(
    (message: string) => {
      if (mounted.current) {
        announce(message)
      } else {
        toast.success(message)
      }
    },
    [announce, mounted]
  )
  return { confirm, clear, statusRegion }
}
