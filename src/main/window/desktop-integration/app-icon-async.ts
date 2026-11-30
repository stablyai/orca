import {
  CUSTOM_APP_ICON_ID,
  normalizeAppIconId
} from '../../../shared/app-lifecycle/identity/app-icon'
import { getCustomAppIconPath, hasCustomAppIconAsync } from './custom-app-icon'
import {
  applyAppIconFromPath,
  getBuiltInAppIconPath
} from './app-icon'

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
