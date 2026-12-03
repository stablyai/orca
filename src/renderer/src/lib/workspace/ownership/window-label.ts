import { translate } from '@/i18n/i18n'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { getWindowOwnershipSnapshot } from './window-ownership-client'

/** Stable display number for a window key (Main = 1, secondary windows >= 2 assigned once on open). */
export function windowNumberForWindowKey(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot = getWindowOwnershipSnapshot()
): number | null {
  if (windowKey === MAIN_WINDOW_KEY) {
    return 1
  }
  const index = snapshot.claims.findIndex((entry) => entry.windowKey === windowKey)
  if (index === -1) {
    return null
  }
  return snapshot.claims[index].windowNumber ?? index + 2
}

/** Format a human-facing window label ("Main Window", "Window 2", ...) from O1's stable window numbers. */
export function formatWindowLabel(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot = getWindowOwnershipSnapshot()
): string {
  if (windowKey === MAIN_WINDOW_KEY) {
    return translate('sidebar.windowMenu.mainWindow', 'Main Window')
  }
  const windowNumber = windowNumberForWindowKey(windowKey, snapshot)
  if (windowNumber !== null) {
    return translate('sidebar.projectWindow.markerWindow', 'Window {{number}}', {
      number: windowNumber
    })
  }
  return translate('sidebar.projectWindow.markerOtherWindow', 'Other window')
}
