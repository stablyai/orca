import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { isWebClientLocation } from '../platform/web-client-location'

export function selectBaselineCards(state: {
  settings: Pick<GlobalSettings, 'desktopLayoutTheme'> | null
}): boolean {
  return state.settings?.desktopLayoutTheme === 'baseline-cards' && !isWebClientLocation()
}
