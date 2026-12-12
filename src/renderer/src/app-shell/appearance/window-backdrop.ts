import {
  useThemeBackgroundStore,
  useWorkspaceBackgroundStore
} from '@/store/appearance/theme-background'
import { activeWindowMaterial } from './window-material-runtime'

/** Something paints under translucent terminals: the window material, a theme image, or the user image. */
export function windowBackdropActive(): boolean {
  return (
    activeWindowMaterial() !== 'off' ||
    useThemeBackgroundStore.getState().active ||
    useWorkspaceBackgroundStore.getState().active
  )
}

export function useWindowBackdropActive(): boolean {
  const themeBackgroundActive = useThemeBackgroundStore((state) => state.active)
  const workspaceBackgroundActive = useWorkspaceBackgroundStore((state) => state.active)
  return activeWindowMaterial() !== 'off' || themeBackgroundActive || workspaceBackgroundActive
}
