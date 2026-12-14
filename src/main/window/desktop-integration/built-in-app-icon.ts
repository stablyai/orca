import { app, BrowserWindow, nativeImage } from 'electron'
import classicIcon from '../../../../resources/icon.png?asset'
import classicDevIcon from '../../../../resources/icon-dev.png?asset'
import classicDevMacIcon from '../../../../resources/icon-dev-mac.png?asset'
import watercolorIcon from '../../../../resources/app-icons/orca-watercolor.png?asset'
import watercolorMacIcon from '../../../../resources/app-icons/orca-watercolor-mac.png?asset'
import blueIcon from '../../../../resources/app-icons/orca-blue.png?asset'
import type { BuiltInAppIconId } from '../../../shared/app-lifecycle/identity/app-icon'
import { persistMacDockIcon } from './app-icon'

const isMac = process.platform === 'darwin'

const BUILT_IN_APP_ICON_PATHS = {
  classic: app.isPackaged ? classicIcon : isMac ? classicDevMacIcon : classicDevIcon,
  watercolor: isMac ? watercolorMacIcon : watercolorIcon,
  blue: blueIcon
} satisfies Record<BuiltInAppIconId, string>

export function applyBuiltInAppIcon(iconId: BuiltInAppIconId): void {
  const image = nativeImage.createFromPath(BUILT_IN_APP_ICON_PATHS[iconId])
  if (image.isEmpty()) {
    return
  }
  if (process.platform === 'darwin') {
    app.dock?.setIcon(image)
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.setIcon(image)
    }
  }
  persistMacDockIcon(iconId)
}
