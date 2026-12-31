import { useCallback, useEffect, useRef, useState } from 'react'
import { triggerWarning } from '../platform/haptics/haptics'

const STRAY_CODE_HINT_MS = 3_000

/** Why the code in view can't pair, until the camera has not seen it for a while; the camera stays on. */
export function useStrayCodeHint() {
  const [hint, setHint] = useState<string | null>(null)
  const lastCode = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const showStrayCode = useCallback((code: string, message: string) => {
    if (code !== lastCode.current) {
      lastCode.current = code
      triggerWarning()
    }
    setHint(message)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      lastCode.current = null
      setHint(null)
    }, STRAY_CODE_HINT_MS)
  }, [])
  return { hint, showStrayCode }
}
