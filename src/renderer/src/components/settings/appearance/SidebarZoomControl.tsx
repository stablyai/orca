import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import { pageZoomLevel } from '@/app-shell/chrome/sidebar-zoom'
import { UIZoomControl } from './UIZoomControl'

export function SidebarZoomControl(): React.JSX.Element {
  const sidebarZoomLevel = useAppStore((s) => s.sidebarZoomLevel)
  const uiZoomLevel = useAppStore((s) => s.uiZoomLevel)
  const setSidebarZoomLevel = useAppStore((s) => s.setSidebarZoomLevel)
  const onChange = useCallback(
    (level: number) => {
      setSidebarZoomLevel(level)
      void window.api.ui.set({ sidebarZoomLevel: level })
    },
    [setSidebarZoomLevel]
  )
  return (
    <UIZoomControl level={sidebarZoomLevel ?? pageZoomLevel(uiZoomLevel)} onChange={onChange} />
  )
}
