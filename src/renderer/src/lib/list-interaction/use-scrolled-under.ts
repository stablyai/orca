import { useEffect, useRef, useState, type RefObject } from 'react'

/** True once the scroller holding the returned sentinel scrolls off its top. The sentinel must be a
 *  zero-height child pinned to the top of a `relative` scroller. */
export function useScrolledUnder(): [RefObject<HTMLDivElement | null>, boolean] {
  const sentinel = useRef<HTMLDivElement | null>(null)
  const [scrolledUnder, setScrolledUnder] = useState(false)
  useEffect(() => {
    const node = sentinel.current
    const root = node?.parentElement
    if (!node || !root || typeof IntersectionObserver === 'undefined') {
      return
    }
    // A zero-height sentinel stops intersecting on the first positive scroll offset.
    const observer = new IntersectionObserver(
      (entries) => {
        // Batched records arrive oldest first; the last one is the current state.
        const entry = entries.at(-1)
        setScrolledUnder(entry ? !entry.isIntersecting : false)
      },
      { root }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [sentinel, scrolledUnder]
}
