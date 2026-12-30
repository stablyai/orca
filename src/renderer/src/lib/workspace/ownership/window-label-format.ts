import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'

/** Stable display number for a window key (Main = 1, secondary windows >= 2 assigned once on open). */
export function windowNumberForWindowKeyFromSnapshot(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot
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

/** Format a human-facing window label ("Main Window", "Window 2", ...) from an explicit snapshot. */
export function formatWindowLabelFromSnapshot(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot,
  t: Translate = translate
): string {
  if (windowKey === MAIN_WINDOW_KEY) {
    return t('sidebar.windowMenu.mainWindow', 'Main Window')
  }
  const windowNumber = windowNumberForWindowKeyFromSnapshot(windowKey, snapshot)
  if (windowNumber !== null) {
    return t('sidebar.projectWindow.markerWindow', 'Window {{number}}', {
      number: windowNumber
    })
  }
  return t('sidebar.projectWindow.markerOtherWindow', 'Other window')
}
