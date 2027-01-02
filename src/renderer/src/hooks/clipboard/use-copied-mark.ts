import { useCallback, useRef, useState } from 'react'

const COPIED_MARK_MS = 1500

/** The "Copied" mark of a copy button: call `showCopied` once the text is on the clipboard. */
export function useCopiedMark(): {
  copied: boolean
  copyButtonRef: (node: HTMLButtonElement | null) => void
  showCopied: () => void
} {
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)
  // Clipboard IPC may settle after unmount; do not start an orphan reset timer.
  const isMountedRef = useRef(false)

  const clearResetTimer = useCallback((): void => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }, [])

  const copyButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      isMountedRef.current = node !== null
      if (node === null) {
        clearResetTimer()
      }
    },
    [clearResetTimer]
  )

  const showCopied = useCallback((): void => {
    if (!isMountedRef.current) {
      return
    }
    clearResetTimer()
    setCopied(true)
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null
      setCopied(false)
    }, COPIED_MARK_MS)
  }, [clearResetTimer])

  return { copied, copyButtonRef, showCopied }
}
