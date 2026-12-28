import { useSyncExternalStore } from 'react'
import {
  getTranslationResourceVersion,
  subscribeTranslationResourceVersion
} from './translation-resource-version'

import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
const zero = () => 0

/** Memoized components that call translate() need this to re-render on language or catalog changes. */
export function useUiLanguageRevision(enabled = true): number {
  return useSyncExternalStore(
    enabled ? subscribeTranslationResourceVersion : subscribeToNothing,
    enabled ? getTranslationResourceVersion : zero,
    getTranslationResourceVersion
  )
}
