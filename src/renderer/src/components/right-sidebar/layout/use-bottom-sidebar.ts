import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'

export function useBottomSidebar(): boolean {
  const position = useAppStoreKey('rightSidebarPosition')
  // A plugin shot with an explicit panel width needs the right-edge layout.
  const fixedWidth = usePluginViewCaptureStore((s) => s.panelWidth !== null)
  return position === 'bottom' && !fixedWidth
}
