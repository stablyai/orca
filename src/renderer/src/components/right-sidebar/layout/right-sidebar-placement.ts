import { useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'

function subscribeToWindowSize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

function isWindowPortrait(): boolean {
  return window.innerHeight > window.innerWidth
}

/** Whether the right sidebar sits above the workspace instead of beside it. */
export function useRightSidebarOnTop(): boolean {
  const placement = useAppStoreKey('rightSidebarPlacement')
  const portrait = useSyncExternalStore(subscribeToWindowSize, isWindowPortrait, () => false)
  // `orca plugin shot --width` asks for an exact width, which only the side placement can give.
  const capturesWidth = usePluginViewCaptureStore((s) => s.panelWidth != null)
  return !capturesWidth && (placement === 'top' || (placement === 'auto' && portrait))
}
