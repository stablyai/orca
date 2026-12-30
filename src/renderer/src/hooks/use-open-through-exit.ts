import { useEffect, useState } from 'react'

// Just past the hover card's 150ms exit.
const EXIT_MS = 200

/** Stays true while a closed card plays its exit, so costly content can unmount afterwards. */
export function useOpenThroughExit(open: boolean): boolean {
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) {
    setMounted(true)
  }
  useEffect(() => {
    if (open || !mounted) {
      return
    }
    const timer = window.setTimeout(() => setMounted(false), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open, mounted])
  return open || mounted
}
