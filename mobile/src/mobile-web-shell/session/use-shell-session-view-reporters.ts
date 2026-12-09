import { useCallback, useEffect, useMemo, type RefObject } from 'react'
import { recordShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import {
  SHELL_STALL_LOG_MS,
  shellStallLine,
  type ShellLogTrace
} from '../diagnostics/shell-lifecycle-log'
import type { ShellForegroundLivenessSnapshot } from '../page-document/shell-foreground-liveness-watchdog'
import type { ShellPageFrame } from '../page-document/shell-page-frame'
import type { MobileWebShellRuntime } from './mobile-web-shell-runtime'
import type {
  MobileWebShellReportedFailure,
  MobileWebShellSession,
  MobileWebShellSessionEvent,
  MobileWebShellSessionState
} from './mobile-web-shell-session-contract'

export function useShellSessionViewReporters(args: {
  hostId: string
  routePathname: string
  state: MobileWebShellSessionState
  pageFrame: ShellPageFrame
  runtime: MobileWebShellRuntime
  epochRef: RefObject<number>
  hostIdRef: RefObject<string>
  connStateRef: RefObject<string>
  sessionRef: RefObject<MobileWebShellSession>
  logTraceRef: RefObject<ShellLogTrace>
  dispatch: (epoch: number, event: MobileWebShellSessionEvent) => void
}) {
  const {
    hostId,
    routePathname,
    state,
    pageFrame,
    runtime,
    epochRef,
    hostIdRef,
    connStateRef,
    sessionRef,
    logTraceRef,
    dispatch
  } = args

  // Log once per parked state identity; shared CHECKING keeps its first timer through checking-to-checking steps.
  useEffect(() => {
    if (shellStallLine(state, sessionRef.current, logTraceRef.current) === null) {
      return
    }
    return runtime.setForegroundTimer(() => {
      const line = shellStallLine(state, sessionRef.current, logTraceRef.current)
      if (line !== null) {
        recordShellLifecycleLine(hostIdRef.current, line)
      }
    }, SHELL_STALL_LOG_MS)
  }, [hostId, hostIdRef, logTraceRef, pageFrame, routePathname, runtime, sessionRef, state])

  // A remount mints the replacement's session before React commits it; drop reports queued by the view it retired.
  const viewSessionId = state.kind === 'ready' ? state.sessionId : null
  const reportFromView = useCallback(
    (event: MobileWebShellSessionEvent): void => {
      const live = sessionRef.current.state
      if (viewSessionId === null || (live.kind === 'ready' && live.sessionId === viewSessionId)) {
        dispatch(epochRef.current, event)
      }
    },
    [dispatch, epochRef, sessionRef, viewSessionId]
  )

  const reportShellFailure = useCallback(
    (reason: MobileWebShellReportedFailure, reclaimed = false, detail?: string) => {
      const event = {
        type: 'shell-failed',
        reason,
        reclaimed,
        ...(detail ? { detail } : {})
      } as const
      // Profile reads come from the screen, not the view, so no retired document can send one.
      return reason === 'host-profile-unreadable'
        ? dispatch(epochRef.current, event)
        : reportFromView(event)
    },
    [dispatch, epochRef, reportFromView]
  )

  const viewReporters = useMemo(
    () => ({
      reportDocumentStarted: () => reportFromView({ type: 'document-started' }),
      reportDocumentLoaded: () => reportFromView({ type: 'document-loaded' }),
      reportPageReady: () => reportFromView({ type: 'page-ready' }),
      reportPagePainted: () => reportFromView({ type: 'page-painted' }),
      reportPageBackClaim: (claimed: boolean) =>
        reportFromView({ type: 'page-back-claim', claimed }),
      reportPageLivenessTimeout: (sessionId: string, timeoutFlow: number) =>
        dispatch(epochRef.current, {
          type: 'page-liveness-timeout',
          sessionId,
          flow: timeoutFlow
        }),
      readLivenessSnapshot: (): ShellForegroundLivenessSnapshot => ({
        state: sessionRef.current.state,
        pageReady: sessionRef.current.pageReady,
        pagePainted: sessionRef.current.pagePainted,
        flow: sessionRef.current.flow,
        routePathname: sessionRef.current.routePathname,
        connState: connStateRef.current,
        autoRemountedOnce: sessionRef.current.autoRemountedOnce
      })
    }),
    [connStateRef, dispatch, epochRef, reportFromView, sessionRef]
  )

  return { reportShellFailure, ...viewReporters }
}
