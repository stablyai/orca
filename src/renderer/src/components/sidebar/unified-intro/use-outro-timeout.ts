import { useEffect, useState } from 'react'
import { closeOutro } from './launcher-intro'

const SHOWN_MS = 10_000

/** Closes the outro after a while, but not under the pointer or the focus. */
export function useOutroTimeout(): {
  setHovered: (hovered: boolean) => void
  setFocused: (focused: boolean) => void
} {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (hovered || focused) {
      return
    }
    const timer = window.setTimeout(closeOutro, SHOWN_MS)
    return () => window.clearTimeout(timer)
  }, [hovered, focused])
  return { setHovered, setFocused }
}
