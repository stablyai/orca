import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { notePageVersion } from '../../transport/connection/mobile-page-client-capabilities'
import {
  createDownloadProgressFeed,
  downloadFraction
} from '../presentation/download-progress-feed'
import type { GenerationStore } from '../generations/generation-store'
import type { GenerationHold } from '../generations/generation-deferred-commits'
import { deriveHostCacheKey } from '../generations/host-cache-key'
import type { FlowManifest } from './mobile-web-shell-session-effects'
import { documentMayTalk } from '../host-gates/mobile-web-shell-gates'
import { readMobileWebShellReachability } from '../host-gates/mobile-web-shell-reachability'
import { createMobileWebShellRuntime, type MobileWebShellRuntime } from './mobile-web-shell-runtime'
import { useMobileWebShellGates } from '../host-gates/use-mobile-web-shell-gates'
import { useResumeSwapConsent } from './use-resume-swap-consent'
import { askPagesAgain, latestAppResumeRound } from './app-resume-rounds'
import { shellPageBackClaimed } from '../page-document/shell-page-back-claim'
import { recordShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import {
  EMPTY_SHELL_LOG_TRACE,
  SHELL_STALL_LOG_MS,
  shellSessionStepLines,
  shellStallLine,
  traceShellStep
} from '../diagnostics/shell-lifecycle-log'
import { shellPageFrame } from '../page-document/shell-page-frame'
import { createSharedPageEffects } from './shared-page-effects'
import type { MobileWebShellSessionView } from './mobile-web-shell-session-view'
import { createShellPageDeadline } from './shell-page-deadline'
import { useShellUpdateCheck } from './use-shell-update-check'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from './mobile-web-shell-session'
import type {
  MobileWebShellReportedFailure,
  MobileWebShellSessionEffect,
  MobileWebShellSessionEvent
} from './mobile-web-shell-session-contract'

// Run reducer effects behind an epoch fence so unmount/host change/retry cannot apply abandoned results to the replacement session.
export function useMobileWebShellSession(args: {
  hostId: string
  routePathname: string
  wide?: boolean
  appNamesRoute?: boolean
  runtime?: MobileWebShellRuntime
}): MobileWebShellSessionView {
  const { hostId, routePathname } = args
  const wide = args.wide === true
  const appNamesRoute = args.appNamesRoute !== false
  const { client, state: connState } = useHostClient(hostId)

  const runtimeRef = useRef<MobileWebShellRuntime | null>(null)
  runtimeRef.current ??= args.runtime ?? createMobileWebShellRuntime()
  const runtime = runtimeRef.current
  const [initialStore] = useState(() => runtime.createStore())
  const storeRef = useRef<GenerationStore | null>(initialStore)

  const sessionRef = useRef(createMobileWebShellSession(routePathname, wide, appNamesRoute))
  const [state, setState] = useState(sessionRef.current.state)
  const [pageReady, setPageReady] = useState(sessionRef.current.pageReady)
  const [pageFrame, setPageFrame] = useState(() => shellPageFrame(sessionRef.current))
  const [backClaimed, setBackClaimed] = useState(() => shellPageBackClaimed(sessionRef.current))
  const [downloadProgress] = useState(createDownloadProgressFeed)
  const scope = `${hostId}\0${routePathname}\0${appNamesRoute}`
  const [noticeSlot, updateCheck] = useShellUpdateCheck(scope, state)
  const hostKey = useMemo(() => deriveHostCacheKey(hostId), [hostId])
  const startedAtRef = useRef(runtime.now())
  const epochRef = useRef(0)
  // Abort abandoned downloads to release their four host read slots.
  const downloadsRef = useRef<Set<AbortController>>(new Set())
  const [deadline] = useState(() => createShellPageDeadline(runtime.setForegroundTimer))
  const hostIdRef = useRef(hostId)
  const sharedPage = useMemo(
    () => createSharedPageEffects({ hostId, session: () => sessionRef.current }),
    [hostId]
  )
  const retryRef = useRef(() => {})
  // The flow's manifest reply, so its download reads windows without asking for the manifest again.
  const manifestRef = useRef<FlowManifest | null>(null)
  // Held while this shell shows a generation, so no update commits under it.
  const holdRef = useRef<GenerationHold | null>(null)
  const logTraceRef = useRef(EMPTY_SHELL_LOG_TRACE)
  const runEffectRef = useRef<
    ((epoch: number, flow: number, effect: MobileWebShellSessionEffect) => void) | null
  >(null)

  const cancelPending = useCallback((): void => {
    downloadsRef.current.forEach((controller) => controller.abort())
    downloadsRef.current.clear()
    deadline.cancel()
  }, [deadline])

  const releaseHold = useCallback((): void => {
    holdRef.current?.release()
    holdRef.current = null
  }, [])

  const dispatch = useCallback(
    (epoch: number, event: MobileWebShellSessionEvent): void => {
      if (epoch !== epochRef.current) {
        return
      }
      const previous = sessionRef.current
      const stepped = reduceMobileWebShellSession(previous, event)
      const trace = traceShellStep(logTraceRef.current, previous, event, stepped.session)
      logTraceRef.current = trace
      for (const line of shellSessionStepLines(previous, event, stepped.session, trace)) {
        recordShellLifecycleLine(hostIdRef.current, line)
      }
      sessionRef.current = stepped.session
      if (stepped.session.flow !== previous.flow) {
        cancelPending()
      }
      const next = stepped.session.state
      // Take the hold before any effect runs, so another shell's open-cache cannot commit under this one.
      // Only cache activations read the existing active build; a foreground download is about to commit a new one.
      if (next.kind === 'ready' || (next.kind === 'activating' && next.source === 'cache')) {
        holdRef.current ??=
          storeRef.current?.holdGeneration(deriveHostCacheKey(hostIdRef.current), {
            swap: () => dispatch(epoch, { type: 'update-swap' }),
            askAgain: () => askPagesAgain(hostIdRef.current),
            latestRound: latestAppResumeRound
          }) ?? null
      } else {
        releaseHold()
      }
      if (next.kind === 'ready') {
        // Before the document loads, so the host never sends this page what it can't draw.
        notePageVersion(hostIdRef.current, next.compat.pageVersion ?? 0)
      }
      if (next.kind === 'fetching') {
        downloadProgress.publish(downloadFraction(next.receivedBytes, next.totalBytes))
      }
      setState(next)
      setPageReady(stepped.session.pageReady)
      setPageFrame(shellPageFrame(stepped.session))
      setBackClaimed(shellPageBackClaimed(stepped.session))
      updateCheck.follow(stepped.session.updateNotice, previous.updateNotice)
      for (const effect of stepped.effects) {
        // Echo the resulting flow so reducer restarts can reject superseded completions.
        runEffectRef.current?.(epoch, stepped.session.flow, effect)
      }
      if (sharedPage.gaveUp(next)) {
        queueMicrotask(() => epoch === epochRef.current && retryRef.current())
      }
    },
    [cancelPending, downloadProgress, releaseHold, sharedPage, updateCheck]
  )

  const invalidate = useCallback((): void => {
    epochRef.current += 1
    cancelPending()
    releaseHold()
    // A rebuilt session restarts flow numbers, so an old reply could otherwise match.
    manifestRef.current = null
  }, [cancelPending, releaseHold])

  const runEffect = useCallback(
    async (epoch: number, flow: number, effect: MobileWebShellSessionEffect): Promise<void> => {
      const store = storeRef.current
      const send = (event: MobileWebShellSessionEvent): void => dispatch(epoch, event)
      if (store !== null && !(await sharedPage.run(effect, { flow, send }))) {
        await updateCheck.run(effect, {
          store,
          client,
          hostId,
          hostKey,
          runtime,
          flow,
          startedAt: startedAtRef.current,
          downloads: downloadsRef.current,
          deadline,
          manifest: manifestRef,
          send
        })
      }
    },
    [client, deadline, dispatch, hostId, hostKey, runtime, sharedPage, updateCheck]
  )
  // Install the runner after commit, before dispatching effects, so discarded renders cannot execute work.
  useEffect(() => {
    runEffectRef.current = (epoch, flow, effect) => {
      void runEffect(epoch, flow, effect)
    }
  }, [runEffect])

  useEffect(() => {
    invalidate()
    hostIdRef.current = hostId
    logTraceRef.current = EMPTY_SHELL_LOG_TRACE
    sessionRef.current = createMobileWebShellSession(routePathname, wide, appNamesRoute)
    startedAtRef.current = runtime.now()
    setState(sessionRef.current.state)
    setPageReady(sessionRef.current.pageReady)
    setPageFrame(shellPageFrame(sessionRef.current))
    updateCheck.reset(scope)
    return invalidate
  }, [appNamesRoute, hostId, invalidate, routePathname, runtime, scope, updateCheck])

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
  }, [hostId, pageFrame, routePathname, runtime, state])

  useEffect(() => {
    dispatch(epochRef.current, { type: 'layout-changed', wide })
  }, [dispatch, wide])

  const liveGates = useHostProtocolGates()
  const provenStatus = useMobileWebShellGates({
    gates: liveGates,
    connState,
    client,
    rearmKey: `${hostId}\0${routePathname}`,
    onGates: useCallback(
      (gates) => dispatch(epochRef.current, { type: 'gates-changed', gates }),
      [dispatch]
    )
  })

  // Judge the live gates against the shown document's own window in this render, so no commit trusts gates the reducer has not seen.
  const hostStatus =
    state.kind === 'ready' &&
    documentMayTalk(state.compat, {
      statusPending: liveGates.statusPending,
      statusReadable: liveGates.statusReadable,
      reachability: readMobileWebShellReachability(connState, client),
      hostCapabilities: liveGates.hostCapabilities,
      hostStatus: liveGates.hostProtocolWindow
    })
      ? provenStatus
      : null

  const retry = useCallback(() => {
    invalidate()
    startedAtRef.current = runtime.now()
    dispatch(epochRef.current, { type: 'retry-pressed' })
  }, [dispatch, invalidate, runtime])
  useEffect(() => {
    retryRef.current = retry
  }, [retry])

  // A remount mints the replacement's session before React commits it; drop reports queued by the view it retired.
  const viewSessionId = state.kind === 'ready' ? state.sessionId : null
  const reportFromView = useCallback(
    (event: MobileWebShellSessionEvent): void => {
      const live = sessionRef.current.state
      if (viewSessionId === null || (live.kind === 'ready' && live.sessionId === viewSessionId)) {
        dispatch(epochRef.current, event)
      }
    },
    [dispatch, viewSessionId]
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
    [dispatch, reportFromView]
  )

  const viewReporters = useMemo(
    () => ({
      reportRouteUnsupported: () => reportFromView({ type: 'route-unsupported' }),
      reportDocumentStarted: () => reportFromView({ type: 'document-started' }),
      reportDocumentLoaded: () => reportFromView({ type: 'document-loaded' }),
      reportPageReady: () => reportFromView({ type: 'page-ready' }),
      reportPagePainted: () => reportFromView({ type: 'page-painted' }),
      reportPageBackClaim: (claimed: boolean) =>
        reportFromView({ type: 'page-back-claim', claimed })
    }),
    [reportFromView]
  )

  const reportSwapSafe = useResumeSwapConsent(holdRef, hostId, () =>
    dispatch(epochRef.current, { type: 'app-resumed' })
  )

  return {
    state,
    downloadProgress,
    pageReady,
    pageFrame,
    pageRoutes: sessionRef.current.pageRoutes,
    pageRouteGrants: sessionRef.current.pageRouteGrants,
    routeGrants: sessionRef.current.routeGrants,
    ownsHostArea: sessionRef.current.ownsHostArea,
    hostStatus,
    noticeSlot,
    retry,
    reportShellFailure,
    ...viewReporters,
    reportSwapSafe,
    backClaimed
  }
}
