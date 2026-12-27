import { useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

/** Whether one Settings visit offers Sidebar appearance: only to people on Tinted, and until Settings
 *  closes, so switching to Default can be undone. */
export function useSidebarAppearanceInSettings(
  settings: Pick<GlobalSettings, 'leftSidebarAppearanceMode'> | null | undefined
): boolean {
  const tinted = settings?.leftSidebarAppearanceMode === 'tinted'
  const [seenTinted, setSeenTinted] = useState(tinted)
  // Why during render: settings can load after Settings mounts.
  if (tinted && !seenTinted) {
    setSeenTinted(true)
  }
  return seenTinted || tinted
}
