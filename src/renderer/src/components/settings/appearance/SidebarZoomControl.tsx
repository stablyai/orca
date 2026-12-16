import { useCallback } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { pageZoomLevel } from '@/app-shell/chrome/sidebar-zoom'
import { UIZoomControl } from './UIZoomControl'

export function SidebarZoomControl(): React.JSX.Element {
  const sidebarZoomLevel = useAppStoreKey('sidebarZoomLevel')
  const uiZoomLevel = useAppStoreKey('uiZoomLevel')
  const onChange = useCallback((level: number) => {
    appStoreActions.setSidebarZoomLevel(level)
    void window.api.ui.set({ sidebarZoomLevel: level })
  }, [])
  return (
    <UIZoomControl level={sidebarZoomLevel ?? pageZoomLevel(uiZoomLevel)} onChange={onChange} />
  )
}
