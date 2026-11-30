import { useCallback, useRef, useState, type RefObject } from 'react'
import type { FlowManifest } from './mobile-web-shell-session-effects'
import type {
  MobileWebShellSession,
  MobileWebShellUpdateNotice
} from './mobile-web-shell-session-contract'

// The episode as rendered, with the epoch it was rendered in, so a tap can only dismiss what it saw.
export type MobileWebShellNoticeView = {
  readonly epoch: number
  readonly notice: MobileWebShellUpdateNotice | null
}

// A background check's controllers and the episode projection. A remount keeps the check's stage; a
// replaced check, a host change or a retry aborts it.
export function useShellCheckCustody(manifestRef: RefObject<FlowManifest | null>) {
  const checkDownloadsRef = useRef<Set<AbortController>>(new Set())
  const [noticeView, setNoticeView] = useState<MobileWebShellNoticeView>(() => ({
    epoch: 0,
    notice: null
  }))

  const cancelCheck = useCallback((): void => {
    checkDownloadsRef.current.forEach((controller) => controller.abort())
    checkDownloadsRef.current.clear()
  }, [])

  const afterStep = useCallback(
    (epoch: number, previous: MobileWebShellSession, next: MobileWebShellSession): void => {
      const ended = previous.updateCheck?.id
      if (ended !== undefined && next.updateCheck?.id !== ended) {
        cancelCheck()
        // The check's asset list served it or never will; release it now rather than at the next flow.
        const held = manifestRef.current?.tag
        if (held !== undefined && 'check' in held && held.check === ended) {
          manifestRef.current = null
        }
      }
      // Same identity when nothing changed, so an unchanged step does not render.
      setNoticeView((prior) =>
        prior.epoch === epoch && prior.notice === next.notice
          ? prior
          : { epoch, notice: next.notice }
      )
    },
    [cancelCheck, manifestRef]
  )

  const resetNotice = useCallback((epoch: number) => setNoticeView({ epoch, notice: null }), [])

  return { checkDownloadsRef, noticeView, cancelCheck, afterStep, resetNotice }
}
