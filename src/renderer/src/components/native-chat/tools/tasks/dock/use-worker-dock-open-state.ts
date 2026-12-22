import { useMemo, useState } from 'react'
import type { WorkerDockOpenState } from './WorkerDockRow'

/** What the user opened or closed in workflow trees, and the map itself to re-measure by. */
export function useWorkerDockOpenState(): {
  opened: WorkerDockOpenState
  openedByUser: ReadonlyMap<string, boolean>
} {
  const [openedByUser, setOpenedByUser] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const opened = useMemo(
    () => ({
      get: (key: string) => openedByUser.get(key),
      set: (key: string, open: boolean) =>
        setOpenedByUser((previous) => new Map(previous).set(key, open))
    }),
    [openedByUser]
  )
  return { opened, openedByUser }
}

/** The row holding a focused element, scrolled into the list's view. Inside an open tree the element
 *  itself is scrolled: such a row can outgrow the list, and scrolling to it would move off focus. */
export function revealWorkerDockRow(target: EventTarget): HTMLElement | null {
  if (!(target instanceof Element)) {
    return null
  }
  const row = target.closest<HTMLElement>('[data-worker-dock-row]')
  if (row) {
    ;(target.closest('[data-worker-dock-workflow]') ? target : row).scrollIntoView({
      block: 'nearest'
    })
  }
  return row
}
