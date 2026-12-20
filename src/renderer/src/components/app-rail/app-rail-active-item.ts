import type { AppRailItemId } from './AppRailButton'

export function resolveAppRailActiveItem(
  topLevel: AppRailItemId | false,
  current: AppRailItemId | null,
  rail: readonly AppRailItemId[],
  settingsActive: boolean
): AppRailItemId | null {
  if (topLevel) {
    return topLevel
  }
  if (current) {
    return rail.includes(current) ? current : 'more'
  }
  return settingsActive ? 'account' : null
}
