import { app, BrowserWindow, nativeImage } from 'electron'
import {
  CUSTOM_APP_ICON_ID,
  normalizeAppIconId
} from '../../../shared/app-lifecycle/identity/app-icon'
import { fitAppIconToPlatformShape } from './platform-app-icon-shape'
import {
  getCustomAppIconPath,
  getCustomAppIconRevision,
  hasCustomAppIconAsync
} from './custom-app-icon'
import { getBuiltInAppIconPath, persistMacDockIcon } from './app-icon'

let customAppIconImageCache: { revision: number; image: Electron.NativeImage } | null = null

export function applyAppIconFromPath(iconPath: string, value: unknown): void {
  let image: Electron.NativeImage
  if (iconPath !== getCustomAppIconPath()) {
    image = nativeImage.createFromPath(iconPath)
  } else {
    const revision = getCustomAppIconRevision()
    if (customAppIconImageCache?.revision !== revision) {
      const shaped = fitAppIconToPlatformShape(nativeImage.createFromPath(iconPath))
      customAppIconImageCache = { revision, image: shaped }
    }
    image = customAppIconImageCache.image
  }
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
  persistMacDockIcon(value)
}

export async function applyAppIconAsync(value: unknown): Promise<void> {
  const iconId = normalizeAppIconId(value)
  const iconPath =
    iconId === CUSTOM_APP_ICON_ID
      ? (await hasCustomAppIconAsync())
        ? getCustomAppIconPath()
        : getBuiltInAppIconPath('classic')
      : getBuiltInAppIconPath(iconId)
  applyAppIconFromPath(iconPath, value)
}
