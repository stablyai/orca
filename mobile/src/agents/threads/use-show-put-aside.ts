import { useEffect } from 'react'
import type { ThreadPutAsideNotice } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'
import { takeThreadPutAside, useLatestThreadPutAside } from './put-aside-reach'
import { forgetReopenedThread } from './reopen-thread'

// Longer than any way back takes, and short enough that it still answers what was just done.
const STANDS_MS = 10_000

/** Shows, once, what was put away in the session this screen was under, as soon as it is in front. */
export function useShowPutAside(
  inFront: boolean,
  show: (notice: ThreadPutAsideNotice) => void
): void {
  const notice = useLatestThreadPutAside()
  useEffect(() => {
    if (inFront && notice && Date.now() - notice.at < STANDS_MS && takeThreadPutAside(notice)) {
      if (notice.closed) {
        // The session's page can't tell this one that the tab it reopened is gone again.
        forgetReopenedThread(notice)
      }
      show(notice)
    }
  }, [inFront, notice, show])
}
