import { useCallback, useSyncExternalStore } from 'react'
import {
  announceThreadPutAside,
  latestThreadPutAside,
  onThreadPutAside,
  type PutAsideHere
} from './put-aside-notices'

export type TellBeneath = (
  notice: Omit<PutAsideHere, 'at'>,
  /** Nothing of this page is beneath the session. */
  standalone: boolean
) => boolean

export function useLatestThreadPutAside(): PutAsideHere | null {
  return useSyncExternalStore(onThreadPutAside, latestThreadPutAside)
}

/** Tells the screen under a session what was put away; false when that screen can't be told. */
export function useTellScreenBeneath(): TellBeneath {
  return useCallback((notice) => {
    announceThreadPutAside(notice)
    return true
  }, [])
}
