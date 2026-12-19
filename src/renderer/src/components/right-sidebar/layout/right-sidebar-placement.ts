import { useRef, useSyncExternalStore } from 'react'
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
  const capturing = usePluginViewCaptureStore((s) => s.capturing)
  const shot = usePluginViewCaptureStore((s) => s.shots)
  const live = !capturesWidth && (placement === 'top' || (placement === 'auto' && portrait))
  // Why pin: the placement is shared with other windows, and a shot measures the panel first and captures that
  // rectangle later; a change in between would move the panel and the shot would return workspace pixels.
  const pinned = useRef<{ shot: number; onTop: boolean } | null>(null)
  if (!capturing) {
    pinned.current = null
    return live
  }
  // A shot that begins before the previous one ended pins afresh.
  if (pinned.current?.shot !== shot) {
    pinned.current = { shot, onTop: live }
  }
  return pinned.current.onTop
}
