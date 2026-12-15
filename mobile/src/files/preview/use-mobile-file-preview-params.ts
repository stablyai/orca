import { useLocalSearchParams, useRoute } from 'expo-router'
import type { RawPreviewRouteParams } from './mobile-file-preview-route'

export function useMobileFilePreviewParams(): RawPreviewRouteParams {
  const params = useLocalSearchParams<RawPreviewRouteParams>()
  // Expo has already parsed the query. Decoding a filename again turns a literal
  // %41 into A or %2F into a path separator. Keep Expo's handling of route segments.
  const raw = useRoute().params
  if (!raw || !('relativePath' in raw) || typeof raw.relativePath !== 'string') {
    return params
  }
  return {
    ...params,
    relativePath: raw.relativePath,
    name: 'name' in raw && typeof raw.name === 'string' ? raw.name : params.name
  }
}
