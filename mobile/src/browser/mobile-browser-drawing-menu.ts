import { ArrowLeftRight, Cast, MapPin, Maximize2, Minimize2 } from 'lucide-react-native'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileBrowserDrawing } from '../storage/preferences'

export type MobileBrowserFullScreenToggle = { active: boolean; onToggle: () => void }

// What a streamed tab offers when the phone can also draw it.
export type MobileBrowserStreamedDrawing = {
  onDrawingChange: (drawing: MobileBrowserDrawing) => void
  fullScreen: MobileBrowserFullScreenToggle | null
}

/** The ⋯ group for how the tab is drawn, and full screen: the same rows whether it streams or the phone draws it. */
export function mobileBrowserDrawingMenu(
  t: Translate,
  drawing: MobileBrowserDrawing,
  { onDrawingChange, fullScreen }: MobileBrowserStreamedDrawing
): ActionSheetAction[] {
  const pick = (next: MobileBrowserDrawing) => () => {
    if (next !== drawing) {
      onDrawingChange(next)
    }
  }
  return [
    {
      id: 'drawStream',
      label: t('settings.browserSettingsScreen.streamDrawing', 'Stream from the host'),
      icon: Cast,
      checked: drawing === 'stream',
      onPress: pick('stream')
    },
    {
      id: 'drawThroughHost',
      label: t('browser.localPane.throughHost', 'Connect through the host'),
      icon: ArrowLeftRight,
      checked: drawing === 'host',
      onPress: pick('host')
    },
    {
      id: 'drawOnPhoneNetwork',
      label: t('browser.localPane.phoneNetwork', "Connect on the phone's network"),
      icon: MapPin,
      checked: drawing === 'phone',
      onPress: pick('phone')
    },
    ...(fullScreen
      ? [
          {
            id: 'fullScreen',
            label: fullScreen.active
              ? t('browser.localPane.leaveFullScreen', 'Leave full screen')
              : t('browser.localPane.fullScreen', 'Full screen'),
            icon: fullScreen.active ? Minimize2 : Maximize2,
            onPress: fullScreen.onToggle
          }
        ]
      : [])
  ]
}
