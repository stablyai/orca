import { classifyRemotePairingHostname } from '../../../../src/shared/remote-runtime/pairing/remote-pairing-address'
import {
  directPathForEndpoint,
  openAuthenticatedDirectEndpoint
} from './mobile-direct-endpoint-probe'
import type { MobileEndpointHysteresis } from '../connection/mobile-endpoint-hysteresis'
import { isDirectMeaningfullyFaster, sampleRoundTripMs } from './mobile-direct-path-latency'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ScheduleTimer } from '../../platform/timer-scheduler'
import type { MobileConnectionPath } from '../connection/stable-logical-rpc-client'

const DIRECT_PROBE_INTERVAL_MS = 15_000
// After a network change the relay redial holds the mutex for about a second.
const ARRIVAL_BLOCKED_RETRY_MS = 500

// A private-address host authenticates well inside 4 s, and a longer bound only holds the probe mutex while away.
// Tailscale, public and custom hosts can cross a slow internet route, so they keep the socket's own 12 s.
export function directProbeTimeoutMsForEndpoint(endpoint: string): number {
  try {
    const kind = classifyRemotePairingHostname(new URL(endpoint).hostname)
    return kind === 'lan' || kind === 'loopback' ? 4_000 : 12_000
  } catch {
    return 12_000
  }
}

export type DirectReturnCandidate = { session: RpcClient; isCurrent: () => boolean }

export class DirectReturnProbe {
  private timer: ReturnType<typeof setTimeout> | null = null

  private stopped = false
  private activeProbe: AbortController | null = null

  constructor(
    private readonly deps: {
      now: () => number
      setTimer: ScheduleTimer
      clearTimer: typeof clearTimeout
      openDirect: () => RpcClient
      openDirectRoutes?: (signal: AbortSignal) => Promise<DirectReturnCandidate | null>
      directPath: Exclude<MobileConnectionPath, 'relay'>
      directProbeTimeoutMs: number
    },
    private readonly hooks: {
      hysteresis: MobileEndpointHysteresis
      canSchedule: () => boolean
      canAttempt: () => boolean
      // Nothing live to flap away from, so an authenticated direct session is taken without hysteresis.
      adoptsAtOnce: () => boolean
      // One round trip on the live Relay, compared against the same read on the direct candidate.
      sampleRelayRoundTripMs: (signal: AbortSignal) => Promise<number | null>
      onProbeResult: (reachable: boolean) => void
      beginOperation: () => void
      migrate: (
        client: RpcClient,
        path: MobileConnectionPath,
        shouldAbort: () => boolean
      ) => Promise<void>
      onDirectMigrated: () => Promise<void>
      afterProbe: () => void
    }
  ) {}

  schedule(delayMs = this.intervalMs()): void {
    if (this.stopped || !this.hooks.canSchedule() || this.timer) {
      return
    }
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      void this.probe()
    }, delayMs)
  }

  probeNow(): void {
    this.clear()
    this.schedule(0)
  }

  // A dial begun on the previous network can only time out, so drop it uncounted and probe now.
  arrive(): void {
    if (this.stopped || !this.hooks.canSchedule()) {
      return
    }
    this.hooks.hysteresis.recordNetworkArrival()
    this.activeProbe?.abort()
    this.clear()
    this.schedule(this.hooks.hysteresis.arrivalWaitMs(this.deps.now()))
  }

  clear(): void {
    if (this.timer) {
      this.deps.clearTimer(this.timer)
      this.timer = null
    }
  }

  // Backgrounding: no scheduled probe, and samples taken before it no longer count as consecutive.
  pause(): void {
    this.clear()
    this.hooks.hysteresis.resetStreak()
  }

  // Abort an in-flight probe without stopping future scheduled probes (e.g. when relay recovery needs the mutex).
  abort(): void {
    this.activeProbe?.abort()
  }

  stop(): void {
    this.stopped = true
    this.clear()
    this.activeProbe?.abort()
  }

  private async probe(): Promise<void> {
    if (this.stopped) {
      return
    }
    const againstLiveRelay = !this.hooks.adoptsAtOnce()
    if (
      !this.hooks.canAttempt() ||
      !this.hooks.hysteresis.canProbe(this.deps.now(), againstLiveRelay)
    ) {
      this.schedule(this.hooks.hysteresis.isArrival() ? ARRIVAL_BLOCKED_RETRY_MS : undefined)
      return
    }
    const startedAt = this.deps.now()
    const controller = new AbortController()
    this.activeProbe = controller
    this.hooks.beginOperation()
    let successful: Awaited<ReturnType<typeof openAuthenticatedDirectEndpoint>> = null
    try {
      const routed = await this.deps.openDirectRoutes?.(controller.signal)
      const cancelled = (): boolean =>
        this.stopped || controller.signal.aborted || !!(routed && !routed.isCurrent())
      successful =
        routed !== undefined
          ? (routed?.session ?? null)
          : await openAuthenticatedDirectEndpoint(
              this.deps.openDirect,
              this.deps.directProbeTimeoutMs,
              controller.signal
            )
      if (cancelled()) {
        return
      }
      this.hooks.onProbeResult(successful !== null)
      if (!successful) {
        this.hooks.hysteresis.recordDirectFailure(this.deps.now())
        return
      }
      if (
        !this.hooks.adoptsAtOnce() &&
        !(await this.confirmsFasterDirect(successful, controller.signal, startedAt, cancelled))
      ) {
        return
      }
      if (cancelled()) {
        return
      }
      const candidate = successful
      // Migration owns the candidate, including closing it if cutover is canceled.
      successful = null
      try {
        const endpoint = candidate.getDirectEndpoint?.()
        await this.hooks.migrate(
          candidate,
          endpoint ? directPathForEndpoint(endpoint) : this.deps.directPath,
          cancelled
        )
      } catch (error) {
        if (cancelled()) {
          return
        }
        throw error
      }
      if (this.stopped) {
        return
      }
      this.hooks.hysteresis.recordDirectMigration()
      await this.hooks.onDirectMigrated()
    } finally {
      this.activeProbe = null
      successful?.close()
      // Release the probe mutex and replay recovery queued by a concurrent relay drop/backoff timer.
      this.hooks.afterProbe()
      this.schedule()
    }
  }

  // Direct replaces a live Relay only when it is consistently and clearly faster; a tie keeps the path stable.
  private async confirmsFasterDirect(
    candidate: RpcClient,
    signal: AbortSignal,
    startedAt: number,
    cancelled: () => boolean
  ): Promise<boolean> {
    const [directMs, relayMs] = await Promise.all([
      sampleRoundTripMs(candidate, this.deps.now, signal),
      this.hooks.sampleRelayRoundTripMs(signal)
    ])
    // Backgrounded or already moved while sampling: this sample no longer decides anything.
    if (cancelled() || !this.hooks.canSchedule()) {
      return false
    }
    // Relay dropped while sampling: nothing live is left to flap away from.
    if (this.hooks.adoptsAtOnce()) {
      return true
    }
    if (!isDirectMeaningfullyFaster(directMs, relayMs)) {
      this.hooks.hysteresis.recordDirectNotFaster(this.deps.now())
      return false
    }
    return this.hooks.hysteresis.recordDirectSuccess(this.deps.now(), startedAt)
  }

  private intervalMs(): number {
    return this.hooks.hysteresis.nextProbeDelayMs(this.deps.now(), DIRECT_PROBE_INTERVAL_MS)
  }
}
