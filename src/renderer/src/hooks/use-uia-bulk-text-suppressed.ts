import { useSyncExternalStore } from 'react'
import {
  isUiaBulkTextSuppressed,
  subscribeChromiumAccessibility
} from '@/lib/markdown/chromium-accessibility-state'

/** True on Windows desktop unless Chromium reports an active screen reader. */
export function useUiaBulkTextSuppressed(): boolean {
  return useSyncExternalStore(subscribeChromiumAccessibility, isUiaBulkTextSuppressed, () => false)
}
