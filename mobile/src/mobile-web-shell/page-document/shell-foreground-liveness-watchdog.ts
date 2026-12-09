import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { recomputeOn } from '../../hooks/recompute-on'
import { BRIDGE_FOREGROUND_LIVENESS_GRACE_MS } from '../bridge/page-lifecycle/bridge-page-liveness'
import { recordShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import type { ShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import { shellLivenessProbeLine } from '../diagnostics/shell-liveness-log'
import {
  createMobileWebShellRuntime,
  type MobileWebShellRuntime
} from '../session/mobile-web-shell-runtime'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'

const BRIDGE_PROBE_ID_PREFIX = 'lp_'
const BRIDGE_PROBE_ID_PAD = 19

export type ShellForegroundLivenessSnapshot = {
  readonly state: MobileWebShellSessionState
  readonly pageReady: boolean
  readonly pagePainted: boolean
  readonly flow: number
  readonly routePathname: string
  readonly connState: string
  readonly autoRemountedOnce: boolean
}

export type ShellForegroundLivenessOutcome =
  | 'skipped-not-ready'
  | 'skipped-not-delivered'
  | 'superseded'
  | 'acked'
  | 'armed'

export type ShellForegroundLivenessWatchdogDeps = {
  readonly graceMs?: number
  readonly readSnapshot: () => ShellForegroundLivenessSnapshot
  readonly sendProbe: (expectedSessionId: string, probeId: string) => Promise<boolean>
  readonly setForegroundTimer: MobileWebShellRuntime['setForegroundTimer']
  readonly onTimeout: (args: { readonly sessionId: string; readonly flow: number }) => void
  readonly onDiagnosticLine?: (line: ShellLifecycleLine) => void
}

export type ShellForegroundLivenessWatchdog = {
  readonly probe: () => Promise<ShellForegroundLivenessOutcome>
  readonly ack: (sessionId: string, probeId: string) => boolean
  readonly cancel: () => void
  readonly syncSession: (sessionId: string | null, flow: number) => void
  readonly hasArmedTimer: () => boolean
}

type InFlightLivenessProbe = {
  readonly sessionId: string
  readonly buildId: string
  readonly flow: number
  readonly probeId: string
  acked: boolean
  cancelled: boolean
  cancelTimer: (() => void) | null
}

function nextProbeId(counter: number): string {
  return `${BRIDGE_PROBE_ID_PREFIX}${counter.toString(36).padStart(BRIDGE_PROBE_ID_PAD, '0')}`
}

export function createShellForegroundLivenessWatchdog(
  deps: ShellForegroundLivenessWatchdogDeps
): ShellForegroundLivenessWatchdog {
  const graceMs = deps.graceMs ?? BRIDGE_FOREGROUND_LIVENESS_GRACE_MS
  let counter = 0
  let inFlight: InFlightLivenessProbe | null = null

  function clearActive(): void {
    const active = inFlight
    if (active === null) {
      return
    }
    active.cancelled = true
    active.cancelTimer?.()
    active.cancelTimer = null
    inFlight = null
  }

  function logProbe(
    kind: 'sent' | 'acked' | 'timed-out',
    probe: InFlightLivenessProbe,
    snapshot: ShellForegroundLivenessSnapshot
  ): void {
    if (!deps.onDiagnosticLine) {
      return
    }
    const outcomeAfter = snapshot.autoRemountedOnce ? 'failed' : 'auto-remount'
    deps.onDiagnosticLine(
      shellLivenessProbeLine(kind, {
        sessionId: probe.sessionId,
        buildId: probe.buildId,
        probeId: probe.probeId,
        pageReady: snapshot.pageReady,
        pagePainted: snapshot.pagePainted,
        routePathname: snapshot.routePathname,
        connState: snapshot.connState,
        ...(kind === 'timed-out' ? { outcomeBefore: 'ready', outcomeAfter } : {})
      })
    )
  }

  async function probe(): Promise<ShellForegroundLivenessOutcome> {
    clearActive()
    const initial = deps.readSnapshot()
    if (initial.state.kind !== 'ready' || !initial.pageReady) {
      return 'skipped-not-ready'
    }
    counter += 1
    const candidate: InFlightLivenessProbe = {
      sessionId: initial.state.sessionId,
      buildId: initial.state.buildId,
      flow: initial.flow,
      probeId: nextProbeId(counter),
      acked: false,
      cancelled: false,
      cancelTimer: null
    }
    inFlight = candidate

    let delivered = false
    try {
      delivered = await deps.sendProbe(candidate.sessionId, candidate.probeId)
    } catch {
      delivered = false
    }

    if (!delivered) {
      if (inFlight === candidate) {
        inFlight = null
      }
      return 'skipped-not-delivered'
    }

    const afterSend = deps.readSnapshot()
    if (
      inFlight !== candidate ||
      candidate.cancelled ||
      afterSend.state.kind !== 'ready' ||
      afterSend.state.sessionId !== candidate.sessionId ||
      afterSend.flow !== candidate.flow ||
      !afterSend.pageReady
    ) {
      if (inFlight === candidate) {
        clearActive()
      }
      return 'superseded'
    }

    logProbe('sent', candidate, afterSend)

    if (candidate.acked) {
      inFlight = null
      logProbe('acked', candidate, afterSend)
      return 'acked'
    }

    candidate.cancelTimer = deps.setForegroundTimer(() => {
      if (inFlight !== candidate || candidate.cancelled || candidate.acked) {
        return
      }
      const atExpiry = deps.readSnapshot()
      inFlight = null
      candidate.cancelTimer = null
      if (
        atExpiry.state.kind !== 'ready' ||
        atExpiry.state.sessionId !== candidate.sessionId ||
        atExpiry.flow !== candidate.flow ||
        !atExpiry.pageReady
      ) {
        return
      }
      logProbe('timed-out', candidate, atExpiry)
      deps.onTimeout({ sessionId: candidate.sessionId, flow: candidate.flow })
    }, graceMs)

    return 'armed'
  }

  function ack(sessionId: string, probeId: string): boolean {
    const active = inFlight
    if (
      active === null ||
      active.cancelled ||
      active.acked ||
      active.sessionId !== sessionId ||
      active.probeId !== probeId
    ) {
      return false
    }
    const current = deps.readSnapshot()
    if (
      current.state.kind !== 'ready' ||
      current.state.sessionId !== active.sessionId ||
      current.flow !== active.flow
    ) {
      clearActive()
      return false
    }
    active.acked = true
    if (active.cancelTimer !== null) {
      active.cancelTimer()
      active.cancelTimer = null
      inFlight = null
      logProbe('acked', active, current)
    }
    return true
  }

  function syncSession(sessionId: string | null, flow: number): void {
    if (inFlight !== null && (inFlight.sessionId !== sessionId || inFlight.flow !== flow)) {
      clearActive()
    }
  }

  return {
    probe,
    ack,
    cancel: clearActive,
    syncSession,
    hasArmedTimer: () => inFlight?.cancelTimer !== null && inFlight !== null
  }
}

export function useShellForegroundLivenessWatchdog(args: {
  hostId: string
  sessionId: string | null
  flow: number
  runtime?: MobileWebShellRuntime
  readSnapshot: () => ShellForegroundLivenessSnapshot
  onTimeout: (sessionId: string, flow: number) => void
}) {
  const [fallbackRuntime] = useState(createMobileWebShellRuntime)
  const setForegroundTimer = (args.runtime ?? fallbackRuntime).setForegroundTimer
  const sendProbeRef = useRef<(sessionId: string, probeId: string) => Promise<boolean>>(() =>
    Promise.resolve(false)
  )
  const latestRef = useRef(args)
  useLayoutEffect(() => {
    latestRef.current = args
  })

  const watchdog = useMemo(
    () =>
      recomputeOn([setForegroundTimer], () =>
        createShellForegroundLivenessWatchdog({
          setForegroundTimer,
          readSnapshot: () => latestRef.current.readSnapshot(),
          sendProbe: (expectedSessionId, probeId) =>
            sendProbeRef.current(expectedSessionId, probeId),
          onTimeout: ({ sessionId, flow }) => latestRef.current.onTimeout(sessionId, flow),
          onDiagnosticLine: (line) => recordShellLifecycleLine(latestRef.current.hostId, line)
        })
      ),
    [setForegroundTimer]
  )

  useEffect(() => {
    watchdog.syncSession(args.sessionId, args.flow)
  }, [args.flow, args.sessionId, watchdog])

  useEffect(() => {
    let away = AppState.currentState !== 'active'
    const leave = (): void => {
      away = true
      watchdog.cancel()
    }
    const enter = (): void => {
      if (!away) {
        return
      }
      away = false
      void watchdog.probe()
    }
    const sub = AppState.addEventListener('change', (next) =>
      next === 'active' ? enter() : leave()
    )
    const androidFocus =
      Platform.OS === 'android'
        ? [
            AppState.addEventListener('blur', leave),
            AppState.addEventListener('focus', () => {
              if (AppState.currentState === 'active') {
                enter()
              }
            })
          ]
        : []
    return () => {
      watchdog.cancel()
      sub.remove()
      for (const listener of androidFocus) {
        listener.remove()
      }
    }
  }, [watchdog])

  return useMemo(
    () => ({
      onPageLivenessAck: (sessionId: string, probeId: string) => {
        watchdog.ack(sessionId, probeId)
      },
      bindSendProbe: (fn: (expectedSessionId: string, probeId: string) => Promise<boolean>) => {
        sendProbeRef.current = fn
      }
    }),
    [watchdog]
  )
}
