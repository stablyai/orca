import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { notePageVersion } from '../../transport/connection/mobile-page-client-capabilities'
import {
  createDownloadProgressFeed,
  downloadFraction,
  type DownloadProgressFeed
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
  shellSessionStepLines,
  traceShellStep
} from '../diagnostics/shell-lifecycle-log'
import { shellPageFrame, type ShellPageFrame } from '../page-document/shell-page-frame'
import type { ShellForegroundLivenessSnapshot } from '../page-document/shell-foreground-liveness-watchdog'
import { createShellPageDeadline } from './shell-page-deadline'
import { useShellSessionViewReporters } from './use-shell-session-view-reporters'
import { useShellUpdateCheck, type ShellNoticeSlot } from './use-shell-update-check'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from './mobile-web-shell-session'
import type {
  MobileWebShellReportedFailure,
  MobileWebShellSessionEffect,
  MobileWebShellSessionEvent,
  MobileWebShellSessionState
} from './mobile-web-shell-session-contract'

export type MobileWebShellSessionView = {
  readonly state: MobileWebShellSessionState
  // Publish before React commit so progress can advance while the JS thread is busy.
  readonly downloadProgress: DownloadProgressFeed
  readonly pageRoutes: readonly string[]
  readonly pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[]
  readonly routeGrants: readonly string[]
  readonly ownsHostArea: boolean
  // Null until this connection's status opened the shown document's window; the bridge holds desktop-bound frames until then.
  readonly hostStatus: ReturnType<typeof useMobileWebShellGates>
  // Explain fallback beside the running page without replacing it; null unless this host and input's document is ready.
  readonly noticeSlot: ShellNoticeSlot | null
  readonly retry: () => void
  readonly reportShellFailure: (
    reason: MobileWebShellReportedFailure,
    reclaimed?: boolean,
    detail?: string
  ) => void
  readonly reportDocumentStarted: () => void
  readonly reportDocumentLoaded: () => void
  readonly reportPageReady: () => void
  readonly reportPagePainted: () => void
  readonly reportPageBackClaim: (claimed: boolean) => void
  readonly reportPageLivenessTimeout: (sessionId: string, flow: number) => void
  readonly readLivenessSnapshot: () => ShellForegroundLivenessSnapshot
  // The page's answer to a return from the background: whether it may reload onto a newer build now.
  readonly reportSwapSafe: (safe: boolean, round: number) => void
  readonly flow: number
  // Project document facts into React state: page-ready alone changes no session-state identity to trigger a render.
  readonly pageReady: boolean
  // Project paint for the same reason: the ready state itself does not change.
  readonly pageFrame: ShellPageFrame
  // Project Back claims so claim-only events still rerender.
  readonly backClaimed: boolean
}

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
  const connStateRef = useRef(connState)
  const [state, setState] = useState(sessionRef.current.state)
  const [flow, setFlow] = useState(sessionRef.current.flow)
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
      if (next.kind === 'ready' || next.kind === 'activating') {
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
      setFlow(stepped.session.flow)
      setPageReady(stepped.session.pageReady)
      setPageFrame(shellPageFrame(stepped.session))
      setBackClaimed(shellPageBackClaimed(stepped.session))
      updateCheck.follow(stepped.session.updateNotice, previous.updateNotice)
      for (const effect of stepped.effects) {
        // Echo the resulting flow so reducer restarts can reject superseded completions.
        runEffectRef.current?.(epoch, stepped.session.flow, effect)
      }
    },
    [cancelPending, downloadProgress, releaseHold, updateCheck]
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
      if (store !== null) {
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
          send: (event) => dispatch(epoch, event)
        })
      }
    },
    [client, deadline, dispatch, hostId, hostKey, runtime, updateCheck]
  )
  useEffect(() => {
    connStateRef.current = connState
  }, [connState])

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
    setFlow(sessionRef.current.flow)
    setPageReady(sessionRef.current.pageReady)
    setPageFrame(shellPageFrame(sessionRef.current))
    updateCheck.reset(scope)
    return invalidate
  }, [appNamesRoute, hostId, invalidate, routePathname, runtime, scope, updateCheck])

  const reporters = useShellSessionViewReporters({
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
  })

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

  const reportSwapSafe = useResumeSwapConsent(holdRef, hostId, () =>
    dispatch(epochRef.current, { type: 'app-resumed' })
  )

  return {
    state,
    flow,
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
    ...reporters,
    reportSwapSafe,
    backClaimed
  }
}
