import { nativeImage } from 'electron'
import blue16 from '../../../resources/tray/orca-win-blue-16.png?asset&asarUnpack'
import blue32 from '../../../resources/tray/orca-win-blue-32.png?asset&asarUnpack'
import classic16 from '../../../resources/tray/orca-win-classic-16.png?asset&asarUnpack'
import classic32 from '../../../resources/tray/orca-win-classic-32.png?asset&asarUnpack'
import watercolor16 from '../../../resources/tray/orca-win-watercolor-16.png?asset&asarUnpack'
import watercolor32 from '../../../resources/tray/orca-win-watercolor-32.png?asset&asarUnpack'
import {
  CUSTOM_APP_ICON_ID,
  normalizeAppIconId,
  type BuiltInAppIconId
} from '../../shared/app-lifecycle/identity/app-icon'
import { createAppIconImage } from '../window/desktop-integration/app-icon'

// White badge keeps built-in glyphs readable on both light and dark Windows trays.
const WINDOWS_TRAY_ICON_PATHS: Record<
  Exclude<BuiltInAppIconId, typeof CUSTOM_APP_ICON_ID>,
  { small: string; retina: string }
> = {
  classic: { small: classic16, retina: classic32 },
  watercolor: { small: watercolor16, retina: watercolor32 },
  blue: { small: blue16, retina: blue32 }
}

export function createWindowsTrayImage(appIcon: unknown): Electron.NativeImage {
  const iconId = normalizeAppIconId(appIcon)
  if (iconId !== CUSTOM_APP_ICON_ID) {
    const { small, retina } = WINDOWS_TRAY_ICON_PATHS[iconId]
    const image = nativeImage.createFromPath(small)
    const { width, height } = image.getSize()
    if (width > 0 && height > 0) {
      const retinaImage = nativeImage.createFromPath(retina)
      const retinaSize = retinaImage.getSize()
      if (retinaSize.width > 0 && retinaSize.height > 0) {
        try {
          // Import/package the 2x asset explicitly instead of relying on bundler-renamed siblings.
          image.addRepresentation({
            scaleFactor: 2,
            dataURL: retinaImage.toDataURL()
          })
        } catch (error) {
          // Bad 2x data may blur high-DPI trays but must not abort tray creation.
          console.warn('[system-tray] Windows retina tray icon could not be added', error)
        }
      } else {
        // Report degraded high-DPI rendering so blurry status icons remain diagnosable.
        console.warn('[system-tray] Windows retina tray icon could not be loaded')
      }
      return image
    }
    console.warn('[system-tray] Windows tray icon could not be loaded')
  }

  // Downscale imported or fallback art for Windows' 16px notification-area slot.
  return createAppIconImage(appIcon).resize({ width: 16, height: 16 })
}
