import { useEffect, useState } from 'react'
import { panelCssZoomFactor } from '@/app-shell/chrome/ui-zoom'
import { useAppStore } from '@/store/index'

// In panel CSS pixels, so resized/hydrated/zoomed sidebars clamped to it cannot cover editor/terminal content.
export function useWindowWidth(): number | null {
  const panelZoom = panelCssZoomFactor(useAppStore((state) => state.uiZoomLevel))
  const [windowWidth, setWindowWidth] = useState(() => getWindowWidth())

  useEffect(() => {
    function update(): void {
      setWindowWidth(getWindowWidth())
    }
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  return windowWidth === null ? null : windowWidth / panelZoom
}

function getWindowWidth(): number | null {
  if (typeof window === 'undefined' || !Number.isFinite(window.innerWidth)) {
    return null
  }
  return window.innerWidth
}
