import { useEffect } from 'react'
import type { ThreadPutAsideNotice } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'
import { takeThreadPutAside } from './put-aside-notices'
import { useLatestThreadPutAside } from './put-aside-reach'
import { forgetReopenedThread } from './reopen-thread'

// Longer than any way back takes, and short enough that it still answers what was just done.
const STANDS_MS = 10_000

let shownAt = 0

/** Shows, once, what was put away in the session this screen was under, as soon as it is in front. */
export function useShowPutAside(
  inFront: boolean,
  show: (notice: ThreadPutAsideNotice) => void
): void {
  const notice = useLatestThreadPutAside()
  useEffect(() => {
    if (inFront && notice && notice.at > shownAt && Date.now() - notice.at < STANDS_MS) {
      shownAt = notice.at
      if (notice.closed) {
        // The session's page can't tell this one that the tab it reopened is gone again.
        forgetReopenedThread(notice)
      }
      show(notice)
      takeThreadPutAside(notice)
    }
  }, [inFront, notice, show])
}
