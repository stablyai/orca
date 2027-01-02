import { classifyRemotePairingHostname } from '#shared/remote-runtime/pairing/remote-pairing-address'
import { openAuthenticatedDirectEndpoint } from './mobile-direct-endpoint-probe'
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

  // Backgrounding: a dial frozen by the OS would only time out and arm the failure cooldown, so drop it uncounted.
  pause(): void {
    this.clear()
    this.abort()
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
    const cancelled = () => this.stopped || controller.signal.aborted
    this.activeProbe = controller
    this.hooks.beginOperation()
    let successful: Awaited<ReturnType<typeof openAuthenticatedDirectEndpoint>> = null
    let stopWatching: (() => void) | undefined
    try {
      successful = await openAuthenticatedDirectEndpoint(
        this.deps.openDirect,
        this.deps.directProbeTimeoutMs,
        controller.signal
      )
      if (cancelled()) {
        return
      }
      if (!successful) {
        this.hooks.onProbeResult(false)
        this.hooks.hysteresis.recordDirectFailure(this.deps.now())
        return
      }
      // A route change can reconnect the same client on a different socket while Relay is answering.
      const candidate = successful
      const checkSession = () => {
        if (candidate.getState() !== 'connected') {
          this.hooks.hysteresis.resetStreak()
          controller.abort()
        }
      }
      stopWatching = candidate.onStateChange(checkSession)
      checkSession()
      if (cancelled()) {
        return
      }
      this.hooks.onProbeResult(true)
      if (
        !this.hooks.adoptsAtOnce() &&
        !(await this.confirmsFasterDirect(candidate, controller.signal, startedAt))
      ) {
        return
      }
      if (cancelled()) {
        return
      }
      // Migration owns the candidate, including closing it if cutover is canceled.
      successful = null
      try {
        await this.hooks.migrate(candidate, this.deps.directPath, cancelled)
      } catch (error) {
        if (cancelled()) {
          return
        }
        throw error
      }
      stopWatching()
      stopWatching = undefined
      if (this.stopped) {
        return
      }
      this.hooks.hysteresis.recordDirectMigration()
      await this.hooks.onDirectMigrated()
    } finally {
      stopWatching?.()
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
    startedAt: number
  ): Promise<boolean> {
    const [directMs, relayMs] = await Promise.all([
      sampleRoundTripMs(candidate, this.deps.now, signal),
      this.hooks.sampleRelayRoundTripMs(signal)
    ])
    // Backgrounded or already moved while sampling: this sample no longer decides anything.
    if (this.stopped || signal.aborted || !this.hooks.canSchedule()) {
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
