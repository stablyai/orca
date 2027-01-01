import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalPromptDelivery } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import { waitForLaunchTuiIdle, type LaunchTuiIdleRuntime } from './antigravity-announcement-dismiss'

export type CarriedWorkerPromptReadiness = {
  agent?: TuiAgent
  hasFetchedBrief: () => boolean
  onBriefFetched: (listener: () => void) => () => void
  onBriefWon?: () => void
  observeTurnStart?: (
    timeoutMs: number,
    signal: AbortSignal
  ) => Promise<RuntimeTerminalPromptDelivery>
  onObservedPrompt?: (prompt: RuntimeTerminalPromptDelivery) => void
}

/**
 * Carried launches start mid-turn from launch argv, so readiness is the brief-fetched stamp or
 * existing turn-start observation — never composer idle. Blocked screens and exits still surface
 * immediately; timeout hands off to the awaiting-agent background path and its 10-minute report.
 */
export function waitForCarriedWorkerReady(
  runtime: LaunchTuiIdleRuntime,
  handle: string,
  carried: CarriedWorkerPromptReadiness,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeTerminalWait> {
  if (signal?.aborted) {
    return Promise.reject(new Error('request_aborted'))
  }
  const readyWait: RuntimeTerminalWait = {
    handle,
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  }
  if (carried.hasFetchedBrief()) {
    carried.onBriefWon?.()
    return Promise.resolve(readyWait)
  }

  const stop = new AbortController()
  const lanes = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal

  return new Promise<RuntimeTerminalWait>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubscribeBrief: (() => void) | undefined

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      unsubscribeBrief?.()
      unsubscribeBrief = undefined
      signal?.removeEventListener('abort', onAbort)
      stop.abort()
    }

    const finishResolve = (wait: RuntimeTerminalWait): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(wait)
    }

    const finishReject = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(error)
    }

    const onAbort = (): void => {
      finishReject(new Error('request_aborted'))
    }

    const finishFromBrief = (): void => {
      carried.onBriefWon?.()
      finishResolve(readyWait)
    }

    unsubscribeBrief = carried.onBriefFetched(finishFromBrief)
    if (carried.hasFetchedBrief()) {
      finishFromBrief()
      return
    }

    if (carried.observeTurnStart) {
      void carried.observeTurnStart(timeoutMs, lanes).then(
        (observed) => {
          if (observed.stages.includes('turn_started') || observed.observation === 'permission') {
            carried.onObservedPrompt?.(observed)
            finishResolve(readyWait)
          }
        },
        () => {
          // Aborted or unavailable; brief_fetched_at, exit/dialog watch, or timeout decides.
        }
      )
    }

    // Surface startup dialogs (login/trust) and terminal exit (while still dismissing Antigravity
    // announcement banners via waitForLaunchTuiIdle), but ignore idle-composer satisfied.
    const tuiIdleWait = carried.agent
      ? waitForLaunchTuiIdle(runtime, handle, carried.agent, timeoutMs, lanes)
      : runtime.parts.input.waitForTerminal(handle, {
          condition: 'tui-idle',
          timeoutMs,
          launchReadiness: true,
          signal: lanes
        })
    void tuiIdleWait.then(
      (wait) => {
        if (!wait.satisfied && (wait.blockedReason || wait.status === 'exited')) {
          finishResolve(wait)
        } else if (wait.satisfied && carried.agent === 'codebuddy' && !lanes.aborted) {
          // The pane can exit after it goes quiet and before the agent fetches the brief.
          void runtime.parts.input
            .waitForTerminal(handle, {
              condition: 'exit',
              timeoutMs,
              signal: lanes,
              outlivesRenderer: true
            })
            .then((exit) => finishResolve({ ...exit, satisfied: false }), finishReject)
        }
      },
      (error: unknown) => {
        if (
          lanes.aborted ||
          (error instanceof Error &&
            (error.message === 'timeout' || error.message === 'request_aborted'))
        ) {
          return
        }
        finishReject(error)
      }
    )

    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => finishReject(new Error('timeout')), Math.max(0, timeoutMs))
  })
}
