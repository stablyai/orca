import { useLayoutEffect, useState } from 'react'

export function useWindowSize(bottom: boolean): number {
  const [size, setSize] = useState(() => (bottom ? window.innerHeight : window.innerWidth))

  useLayoutEffect(() => {
    const shell = bottom ? document.querySelector('[data-bottom-sidebar]') : null
    const workspace = shell?.querySelector('[data-workspace-shell-content]')
    if (shell && workspace && typeof ResizeObserver !== 'undefined') {
      // Exclude the status bar and any titlebar above the workspace from the split.
      const measure = (): void => {
        setSize(
          Math.floor(shell.getBoundingClientRect().bottom - workspace.getBoundingClientRect().top)
        )
      }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(shell)
      observer.observe(workspace)
      return () => observer.disconnect()
    }
    const update = (): void => setSize(bottom ? window.innerHeight : window.innerWidth)
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [bottom])

  return size
}
