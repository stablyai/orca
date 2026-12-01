import type {
  HttpLinkActionDestinations,
  LinkActionContext
} from '@/lib/browser/navigation/http-link-destinations'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { httpLinkModeFor, usesHttpLinkMode } from './http-link-mode'

export function isLinkDiscoveryPending(settings: GlobalSettings | null): boolean {
  return Boolean(
    settings &&
    usesHttpLinkMode() &&
    httpLinkModeFor(settings) === 'open' &&
    settings.openLinksInAppPreferencePrompted !== true
  )
}

export function canDiscoverLink(
  url: string,
  destinations: HttpLinkActionDestinations,
  context: LinkActionContext
): boolean {
  if (
    !context.clickHostId ||
    !destinations.alternate ||
    destinations.primary === destinations.alternate ||
    destinations.plainClick
  ) {
    return false
  }
  const parsed = URL.parse(url)
  return Boolean(parsed?.host && (parsed.protocol === 'http:' || parsed.protocol === 'https:'))
}
