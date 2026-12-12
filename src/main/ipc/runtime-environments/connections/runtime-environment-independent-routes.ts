import type { RuntimeHostStatusResponse } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  IndependentRouteDial,
  PairedRuntimeConnection
} from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type { DirectRouteController } from '../../../../shared/remote-runtime/routes/direct-route-controller'
import { routeDialWindow } from '../../../../shared/remote-runtime/routes/route-dial'
import {
  routeCandidates,
  RouteError,
  type RoutePreferences
} from '../../../../shared/remote-runtime/routes/route-preferences'
import { DirectProbeFailure, probeDesktopRoute } from './runtime-environment-direct-probe'

function retryable(error: unknown): boolean {
  if (error instanceof DirectProbeFailure) {
    return error.problem === 'unreachable' || error.problem === 'trust'
  }
  return (
    error instanceof RemoteRuntimeClientError &&
    (error.code === 'remote_runtime_unavailable' ||
      error.code === 'runtime_timeout' ||
      error.pairingStage === 'host-identity')
  )
}

function phaseBudgetMs(deadline: number, phases: number): number {
  return Math.max(1, Math.floor((deadline - performance.now()) / phases))
}

/** Independent sockets follow committed pins and removals, never the control socket's liveness. */
export class IndependentDesktopRoutes {
  private readonly lifetimes = new Map<string, AbortController>()

  retain(prefs: RoutePreferences, paired: string): void {
    const allowed = new Set(routeCandidates(prefs).map((r) => r.url ?? paired))
    for (const [endpoint, lifetime] of this.lifetimes) {
      if (!allowed.has(endpoint)) {
        this.lifetimes.delete(endpoint)
        lifetime.abort(new RouteError('cancelled'))
      }
    }
  }

  dispose(): void {
    for (const lifetime of this.lifetimes.values()) {
      lifetime.abort(new RouteError('cancelled'))
    }
    this.lifetimes.clear()
  }

  private lifetime(endpoint: string): AbortSignal {
    let controller = this.lifetimes.get(endpoint)
    if (!controller) {
      controller = new AbortController()
      this.lifetimes.set(endpoint, controller)
    }
    return controller.signal
  }

  async connect<T>(
    connection: PairedRuntimeConnection,
    routes: DirectRouteController<RuntimeHostStatusResponse>,
    dial: IndependentRouteDial<T>
  ): Promise<T> {
    const { signal, failed, deadline } = dial
    const { paired, prefs, activeId } = routes
    const endpoints = routeCandidates(prefs, activeId).map((r) => r.url ?? paired)
    const recent = [...(failed ?? [])]
    endpoints.sort((a, b) => recent.indexOf(a) - recent.indexOf(b))
    for (const endpoint of recent) {
      if (!endpoints.includes(endpoint)) {
        failed?.delete(endpoint)
      }
    }
    const targets = endpoints.map((endpoint) => ({ endpoint, retired: this.lifetime(endpoint) }))
    for (const [index, { endpoint, retired }] of targets.entries()) {
      signal.throwIfAborted()
      retired.throwIfAborted()
      const limit = new AbortController()
      const attempt = AbortSignal.any([signal, retired, limit.signal])
      const remaining = targets.length - index
      const expire = (): void =>
        limit.abort(new RemoteRuntimeClientError('runtime_timeout', 'Remote address timed out.'))
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const quick = routeDialWindow(endpoint, targets.length, true)
        if (quick !== undefined) {
          // Charge both authentication and the status reply to one share. Reserve another for open.
          const budget = Math.min(quick, phaseBudgetMs(deadline, remaining * 2))
          timer = setTimeout(expire, budget)
          await probeDesktopRoute(connection, endpoint, budget, attempt, budget)
          clearTimeout(timer)
          attempt.throwIfAborted()
        }
        if (remaining > 1) {
          timer = setTimeout(expire, phaseBudgetMs(deadline, remaining * 2 - 1))
        }
        const result = await dial.open(endpoint, attempt)
        attempt.throwIfAborted()
        return result
      } catch (error) {
        retired.throwIfAborted()
        const failure: unknown = attempt.aborted ? attempt.reason : error
        if (retryable(failure)) {
          failed?.delete(endpoint)
          failed?.add(endpoint)
          if (!signal.aborted && remaining > 1) {
            continue
          }
        }
        if (failure instanceof DirectProbeFailure) {
          const { code, message } = failure.failure.error
          throw new RemoteRuntimeClientError(code, message)
        }
        throw failure
      } finally {
        clearTimeout(timer)
      }
    }
    throw new RouteError('unreachable')
  }
}
