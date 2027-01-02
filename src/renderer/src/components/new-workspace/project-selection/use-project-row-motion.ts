import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  playProjectRowMotion,
  takeProjectRowSnapshot,
  type ProjectRowSnapshot
} from './project-row-animation'

/** Slides the row's items from where they were to where a change puts them. */
export function useProjectRowMotion(rowRef: RefObject<HTMLElement | null>): {
  leavingRef: RefObject<HTMLSpanElement | null>
  capture: (acted: string) => void
} {
  const leavingRef = useRef<HTMLSpanElement>(null)
  const snapshotRef = useRef<ProjectRowSnapshot | null>(null)
  const runningRef = useRef<Animation[]>([])

  const capture = useCallback(
    (acted: string | null, pinChanged = false): void => {
      const row = rowRef.current
      if (!row) {
        return
      }
      const earlier = snapshotRef.current
      // A drop is captured first, then its pin change: both belong to one move.
      const snapshot = earlier
        ? {
            ...earlier,
            acted: earlier.acted ?? acted,
            pinChanged: earlier.pinChanged || pinChanged
          }
        : takeProjectRowSnapshot(row, acted, pinChanged)
      snapshotRef.current = snapshot
      // The change commits before this; later renders must not replay it.
      setTimeout(() => {
        if (snapshotRef.current === snapshot) {
          snapshotRef.current = null
        }
      })
    },
    [rowRef]
  )

  // Pins also change from the list and from other windows.
  useEffect(() => {
    let before = useAppStore.getState().pinnedProjectIds
    return subscribeAppStoreKeys(['pinnedProjectIds'], () => {
      const now = useAppStore.getState().pinnedProjectIds
      const changed = [
        ...now.filter((id) => !before.includes(id)),
        ...before.filter((id) => !now.includes(id))
      ]
      before = now
      capture(changed.length === 1 ? changed[0] : null, changed.length === 1)
    })
  }, [capture])

  useLayoutEffect(() => {
    if (rowRef.current && leavingRef.current && snapshotRef.current) {
      runningRef.current.forEach((animation) => animation.cancel())
      runningRef.current = playProjectRowMotion(
        rowRef.current,
        leavingRef.current,
        snapshotRef.current
      )
    }
  })

  return { leavingRef, capture }
}
