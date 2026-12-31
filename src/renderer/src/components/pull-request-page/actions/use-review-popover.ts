import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function useReviewPopover(headSha: string | undefined) {
  const [open, setOpen] = useState(false)
  const reviewedHead = useRef(headSha)

  // The header can open before details arrive. Keep the first known head until close.
  useLayoutEffect(() => {
    if (!open || !reviewedHead.current) {
      reviewedHead.current = headSha
    }
  }, [open, headSha])

  function checkHead(): boolean {
    if (reviewedHead.current !== headSha) {
      toast.error(codeHostErrorText({ errorCode: 'github.reviewHeadChanged' }))
      setOpen(false)
      return false
    }
    return true
  }

  return { open, setOpen, checkHead }
}
