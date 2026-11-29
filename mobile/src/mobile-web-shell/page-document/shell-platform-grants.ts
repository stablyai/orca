import { Platform } from 'react-native'
import { BRIDGE_RECENT_PHOTOS_VERB } from '../bridge/native-capabilities/bridge-recent-photos-verb'

// Recent photos are iOS-only (Android would need READ_MEDIA_IMAGES), so other shells never grant them.
export function shellPlatformRouteGrants(routeGrants: readonly string[]): readonly string[] {
  return Platform.OS === 'ios'
    ? routeGrants
    : routeGrants.filter((grant) => grant !== BRIDGE_RECENT_PHOTOS_VERB)
}
