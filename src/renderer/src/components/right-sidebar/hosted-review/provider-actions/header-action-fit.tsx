import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

function px(value: string): number {
  return Number.parseFloat(value) || 0
}

/** Outer width at full text: a truncating child reports its full text through scrollWidth. */
function fullWidth(el: Element): number {
  const style = getComputedStyle(el)
  const width = Math.max(el.scrollWidth, el.getBoundingClientRect().width)
  return width + px(style.marginLeft) + px(style.marginRight)
}

/** Whether Refresh fits on the byline row beside the untruncated byline; otherwise it moves into ⋯. */
export function useHeaderRefreshFit() {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const [refreshInMenu, setRefreshInMenu] = useState(false)
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) {
      return
    }
    const measure = () => {
      const byline = row.querySelector<HTMLElement>('[data-fit-byline]')
      const menu = row.querySelector<HTMLElement>('[data-fit-menu]')
      if (!byline || !menu) {
        return
      }
      const others = [...row.children].filter(
        (el) => el !== byline && !el.hasAttribute('data-fit-refresh')
      )
      // Refresh is an icon-toolbar square, like ⋯.
      const refreshWidth = menu.offsetWidth
      const needed =
        [...byline.children].reduce((sum, el) => sum + fullWidth(el), 0) +
        others.reduce((sum, el) => sum + fullWidth(el), 0) +
        refreshWidth +
        // One gap between each of the byline, Refresh and the others.
        px(getComputedStyle(row).columnGap) * (others.length + 1)
      const next = needed > row.clientWidth + 0.5
      setRefreshInMenu((prev) => (prev === next ? prev : next))
    }
    measure()
    // Commit before paint, so a longer byline never shows a frame with Refresh overlapping it.
    const remeasure = () => flushSync(measure)
    const observer = new ResizeObserver(remeasure)
    observer.observe(row)
    // The author, number and age can change text without the row resizing.
    const mutations = new MutationObserver(remeasure)
    mutations.observe(row, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [])
  return { rowRef, refreshInMenu }
}
