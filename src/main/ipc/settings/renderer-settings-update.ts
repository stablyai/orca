import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  NEW_TAB_MENU_LAYOUT_SETTING,
  normalizeNewTabMenuLayout
} from '../../../shared/new-tab-menu/new-tab-menu-layout'
import { validateDesktopSettingsUpdate } from '#shared/desktop-settings/desktop-settings-update-schema'

export function sanitizeRendererSettingsUpdate(
  args: Partial<GlobalSettings>,
  currentSettings?: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const sanitizedArgs = validateDesktopSettingsUpdate(args, currentSettings)
  for (const key of Object.values(NEW_TAB_MENU_LAYOUT_SETTING)) {
    if (Object.hasOwn(sanitizedArgs, key)) {
      sanitizedArgs[key] = normalizeNewTabMenuLayout(sanitizedArgs[key])
    }
  }
  return sanitizedArgs
}
