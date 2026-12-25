import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import { formatWindowLabelFromSnapshot } from './window-label-format'
import { getWindowOwnershipSnapshot } from './window-ownership-client'

/** Format a human-facing window label ("Main Window", "Window 2", ...) from main's stable window numbers. */
export function formatWindowLabel(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot = getWindowOwnershipSnapshot(),
  t: Translate = translate
): string {
  return formatWindowLabelFromSnapshot(windowKey, snapshot, t)
}
