import { nativeTheme } from 'electron'
import { watchLinuxPortalColorScheme } from './linux-portal-color-scheme'
import { createNativeThemeSourceController } from './native-theme-source-controller'

// Why: on Linux Electron ignores later XDG portal color-scheme changes (electron/electron#25925).
export const setNativeThemeSource = createNativeThemeSourceController(
  nativeTheme,
  process.platform === 'linux' ? watchLinuxPortalColorScheme : null
)
