import { useCallback, useSyncExternalStore } from 'react'
import { useRouter } from 'expo-router'
import {
  announceThreadPutAside,
  latestThreadPutAside,
  onThreadPutAside,
  type PutAsideHere
} from './put-aside-notices'

export { takeThreadPutAside } from './put-aside-notices'

export type TellBeneath = (notice: Omit<PutAsideHere, 'at'>) => boolean

export function useLatestThreadPutAside(): PutAsideHere | null {
  return useSyncExternalStore(onThreadPutAside, latestThreadPutAside)
}

/** Tells the screen under a session what was put away; false when that screen can't be told. */
export function useTellScreenBeneath(): TellBeneath {
  const router = useRouter()
  return useCallback((notice) => router.canGoBack() && announceThreadPutAside(notice), [router])
}
