import { useRef } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'

/** A slow clipboard write can outlive its button, e.g. when the viewer closes. */
export function useCopyConfirmation(statusClassName?: string) {
  const mounted = useMountedRef()
  const latest = useRef(0)
  const { announce, clear, message, statusRegion } = useStatusAnnouncement(2000, statusClassName)

  const beginCopy = () => {
    const attempt = ++latest.current
    clear()
    return (confirmation: string): void => {
      if (attempt !== latest.current) {
        return
      }
      if (mounted.current) {
        announce(confirmation)
      } else {
        toast.success(confirmation)
      }
    }
  }
  return { beginCopy, message, statusRegion }
}
