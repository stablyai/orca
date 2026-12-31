import {
  isAppearanceSettingVisible,
  type AppearanceSetting
} from '#shared/settings/appearance-menu'
import type { Store } from '../loading-store/store'

export function toggleAppearanceSetting(store: Store, key: AppearanceSetting): void {
  const next = !isAppearanceSettingVisible(store.getSettings(), key)
  store.updateSettings({ [key]: next }, { notifyListeners: true })
}
