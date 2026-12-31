import { useSyncExternalStore } from 'react'
import { getPageTextScale, subscribePageTextScale } from '../platform/web-document/page-text-scale'

/** react-native-web always reports 1. */
export function useSystemTextScale(): number {
  return useSyncExternalStore(subscribePageTextScale, getPageTextScale, getPageTextScale)
}
