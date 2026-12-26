import { Platform } from 'react-native'
import { BRIDGE_RECENT_PHOTOS_VERB } from '../bridge/native-capabilities/bridge-recent-photos-verb'

// Recent photos are iOS-only (Android would need READ_MEDIA_IMAGES), so other shells never grant them.
// The route's grants and each page route's pair are filtered alike, so a same-page hop still matches.
export function shellPlatformRouteGrants(routeGrants: readonly string[]): readonly string[] {
  return Platform.OS === 'ios'
    ? routeGrants
    : routeGrants.filter((grant) => grant !== BRIDGE_RECENT_PHOTOS_VERB)
}

export function shellPlatformPageRouteGrants<Pair extends { readonly grants: readonly string[] }>(
  pairs: readonly Pair[]
): readonly Pair[] {
  return Platform.OS === 'ios'
    ? pairs
    : pairs.map((pair) => ({ ...pair, grants: shellPlatformRouteGrants(pair.grants) }))
}
