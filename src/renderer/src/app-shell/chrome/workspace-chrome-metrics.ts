import { useAppStoreKey } from '@/store/use-app-store-keys'

// Board sheets portal to document.body and must reserve window chrome explicitly.
export const WORKSPACE_TOP_CHROME_HEIGHT = 36
export const STATUS_BAR_RESERVE_HEIGHT = 24

export function useStatusBarZoom(): number {
  return useAppStoreKey('statusBarSize') / 100
}

export function useStatusBarHeight(visible = true): number {
  const zoom = useStatusBarZoom()
  return visible ? STATUS_BAR_RESERVE_HEIGHT * zoom : 0
}
