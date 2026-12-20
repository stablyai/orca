import { useEffect, useRef, type RefObject } from 'react'

/** Once `busy` ends, an armed `target` takes focus, which pressing the card's button and then disabling
 *  it took away, unless the owner moved focus elsewhere meanwhile. */
export function useRefocusAfterBusy(busy: boolean): {
  target: RefObject<HTMLButtonElement | null>
  arm: () => void
} {
  const target = useRef<HTMLButtonElement>(null)
  const armed = useRef(false)
  useEffect(() => {
    const node = target.current
    if (busy || !armed.current || !node) {
      return
    }
    armed.current = false
    const active = document.activeElement
    if (!active || active === document.body || active === node) {
      node.focus()
    }
  }, [busy])
  return { target, arm: () => void (armed.current = true) }
}
