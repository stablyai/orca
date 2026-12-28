import { useEffect, useState } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'

let supported: boolean | null = null

/** Whether this machine can show the pet in its own window; null until main answers. */
export function usePetWindowSupported(): boolean | null {
  const [known, setKnown] = useState(() => (isPairedWebClientWindow() ? false : supported))
  useEffect(() => {
    if (known !== null) {
      return
    }
    let mounted = true
    window.api.petWindow
      .isSupported()
      .catch(() => false)
      .then((answer) => {
        supported = answer
        if (mounted) {
          setKnown(answer)
        }
      })
    return () => {
      mounted = false
    }
  }, [known])
  return known
}
