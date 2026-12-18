import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import {
  formatWindowLabelFromSnapshot,
  windowNumberForWindowKeyFromSnapshot
} from './window-label-format'
import { getWindowOwnershipSnapshot } from './window-ownership-client'

/** Stable display number for a window key (Main = 1, secondary windows >= 2 assigned once on open). */
export function windowNumberForWindowKey(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot = getWindowOwnershipSnapshot()
): number | null {
  return windowNumberForWindowKeyFromSnapshot(windowKey, snapshot)
}

/** Format a human-facing window label ("Main Window", "Window 2", ...) from O1's stable window numbers. */
export function formatWindowLabel(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot = getWindowOwnershipSnapshot(),
  t: Translate = translate
): string {
  return formatWindowLabelFromSnapshot(windowKey, snapshot, t)
}
