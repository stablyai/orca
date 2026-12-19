import { useEffect, useState, type ReactNode } from 'react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'

/** Deferred so a fast local round-trip never flashes a spinner; the button greys at once. */
const PENDING_SPINNER_DELAY_MS = 200

/** Reuse the icon’s size for the delayed spinner so pending actions cannot resize the button. */
export function NativeChatPendingIcon({
  pending,
  delayMs = PENDING_SPINNER_DELAY_MS,
  className,
  children
}: {
  pending: boolean
  delayMs?: number
  /** The icon's size classes, given to the spinner too. */
  className: string
  children: ReactNode
}): React.JSX.Element {
  const [showSpinner, setShowSpinner] = useState(false)
  useEffect(() => {
    if (!pending) {
      setShowSpinner(false)
      return
    }
    const timer = setTimeout(() => setShowSpinner(true), delayMs)
    return () => clearTimeout(timer)
  }, [delayMs, pending])
  return showSpinner ? <LoadingSpinner className={className} /> : <>{children}</>
}
