import { useLayoutEffect, useRef, useState } from 'react'

/** How many leading items of a hidden full-width copy fit in `lines` wrapped lines; null until measured. */
export function useWrapFit(lines: number, contentKey: string) {
  const measureRef = useRef<HTMLDivElement | null>(null)
  const [fit, setFit] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = measureRef.current
    if (!el) {
      return
    }
    const measure = () => {
      const items = [...el.querySelectorAll<HTMLElement>('[data-fit-item]')]
      const tops = [...new Set(items.map((item) => item.offsetTop))].sort((a, b) => a - b)
      const allowed = new Set(tops.slice(0, lines))
      setFit(items.filter((item) => allowed.has(item.offsetTop)).length)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [lines, contentKey])
  return { measureRef, fit }
}
