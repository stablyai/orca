import { create } from 'zustand'

/** True while the active app theme paints a background image under translucent terminals. */
export const useThemeBackgroundStore = create<{ active: boolean }>()(() => ({ active: false }))

/** True while a user background image is painted behind the workspace's translucent surfaces. */
export const useWorkspaceBackgroundStore = create<{ active: boolean }>()(() => ({ active: false }))
