import type { HostEndpoint } from '../../host-catalog/host-endpoints'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState, ForegroundNudgeReason } from './connection-state'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import { directPathForEndpoint } from '../relay/mobile-direct-endpoint-probe'
import { isLinkLocalEndpoint } from '../../../../src/shared/network/link-local-address'
import {
  defaultCancelTimer,
  defaultScheduleTimer,
  type ScheduleTimer
} from '../../platform/timer-scheduler'
import {
  hostEndpointCandidates,
  openFirstReachableHostEndpoint,
  rotateHostEndpointCandidates
} from './host-endpoint-selection'
import { lastGoodHostEndpointHere, recordHostGoodEndpoint } from './host-endpoint-memory'

const INITIAL_PROBE_DELAY_MS = 1_500
const RETRY_DELAYS_MS = [4_000, 8_000, 15_000, 30_000]
const SELECTION_BUDGET_MS = 12_000

/**
 * Switches an unconnected host to another saved endpoint. It never races a healthy session: it waits
 * while the primary dials, stops once anything connects, and leaves relay recovery to the supervisor.
 */
export class HostEndpointFallback {
  private timer: ReturnType<typeof setTimeout> | null = null
  private selection: AbortController | null = null
  private retryIndex = 0
  private probeCursor = 0
  private stopped = false
  private started = false
  private foreground = true
  private activeEndpoint: string
  private unsubscribe: (() => void) | null = null
  private readonly setTimer: ScheduleTimer
  private readonly clearTimer: typeof clearTimeout

  constructor(
    private readonly deps: {
      logical: StableLogicalRpcClient
      hostId: string
      endpoints: readonly HostEndpoint[]
      activeEndpoint: string
      openDirect: (endpoint: string) => RpcClient
      isForeground: () => boolean
      hasRelay: boolean
      lastGoodEndpoint?: typeof lastGoodHostEndpointHere
      recordGoodEndpoint?: typeof recordHostGoodEndpoint
      onSelected?: (endpoint: string) => void
      setTimer?: ScheduleTimer
      clearTimer?: typeof clearTimeout
    }
  ) {
    this.activeEndpoint = deps.activeEndpoint
    this.foreground = deps.isForeground()
    this.setTimer = deps.setTimer ?? defaultScheduleTimer
    this.clearTimer = deps.clearTimer ?? defaultCancelTimer
  }

  start(): void {
    if (this.started || this.stopped || this.deps.endpoints.length < 2) {
      return
    }
    this.started = true
    this.unsubscribe = this.deps.logical.onStateChange((state) => this.handleState(state))
    this.handleState(this.deps.logical.getState())
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) {
      return
    }
    this.foreground = foreground
    if (!foreground) {
      this.cancel()
      return
    }
    if (this.deps.logical.getState() !== 'connected') {
      this.schedule(0)
    }
  }

  nudge(reason: ForegroundNudgeReason): void {
    if (!this.started || this.stopped) {
      return
    }
    if (reason === 'network-change') {
      this.retryIndex = 0
      this.probeCursor = 0
      this.cancel()
      this.schedule(0)
      return
    }
    if (this.deps.logical.getState() !== 'connected') {
      this.schedule(0)
    }
  }

  stop(): void {
    this.stopped = true
    this.cancel()
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  private handleState(state: ConnectionState): void {
    if (this.stopped) {
      return
    }
    if (state === 'connected') {
      this.retryIndex = 0
      this.probeCursor = 0
      this.clear()
      // Relay is the supervisor's route; a direct endpoint is not what answered.
      if (this.deps.logical.getActivePath() !== 'relay') {
        void this.remember(this.activeEndpoint)
      }
      return
    }
    this.schedule(this.retryIndex === 0 ? INITIAL_PROBE_DELAY_MS : this.retryDelayMs())
  }

  private schedule(delayMs: number): void {
    if (this.stopped || !this.started || !this.foreground || this.timer) {
      return
    }
    this.timer = this.setTimer(() => {
      this.timer = null
      void this.attempt()
    }, delayMs)
  }

  private clear(): void {
    if (this.timer) {
      this.clearTimer(this.timer)
      this.timer = null
    }
  }

  private cancel(): void {
    this.clear()
    this.selection?.abort()
  }

  private retryDelayMs(): number {
    return RETRY_DELAYS_MS[Math.min(Math.max(this.retryIndex - 1, 0), RETRY_DELAYS_MS.length - 1)]!
  }

  private async attempt(): Promise<void> {
    const { logical, hostId, endpoints } = this.deps
    if (this.stopped || !this.foreground || this.selection) {
      return
    }
    if (logical.getState() === 'connected') {
      return
    }
    if (logical.getPendingPath() === 'relay') {
      this.retryIndex += 1
      this.schedule(this.retryDelayMs())
      return
    }

    const readLastGood = this.deps.lastGoodEndpoint ?? lastGoodHostEndpointHere
    const lastGood = await readLastGood(
      hostId,
      endpoints.map((endpoint) => endpoint.address)
    )
    if (this.stopped || !this.foreground || this.selection) {
      return
    }
    if (logical.getState() === 'connected' || logical.getPendingPath() === 'relay') {
      return
    }
    const candidates = hostEndpointCandidates(endpoints, this.activeEndpoint, lastGood).filter(
      (endpoint) => !(this.deps.hasRelay && this.isUndialable(endpoint.address))
    )
    if (candidates.length === 0) {
      this.retryIndex += 1
      this.schedule(this.retryDelayMs())
      return
    }

    const selection = new AbortController()
    this.selection = selection
    const previousEndpoint = this.activeEndpoint
    let picked: Awaited<ReturnType<typeof openFirstReachableHostEndpoint>> = null
    try {
      picked = await openFirstReachableHostEndpoint({
        candidates: rotateHostEndpointCandidates(candidates, this.probeCursor),
        openDirect: this.deps.openDirect,
        signal: selection.signal,
        budgetMs: SELECTION_BUDGET_MS,
        onAttempt: () => {
          this.probeCursor = (this.probeCursor + 1) % candidates.length
        }
      })
      const selected = picked
      if (
        !selected ||
        this.stopped ||
        selection.signal.aborted ||
        logical.getState() === 'connected' ||
        logical.getPendingPath() === 'relay' ||
        logical.getActivePath() === 'relay'
      ) {
        return
      }
      // Migration owns the candidate, including closing it if cutover is canceled.
      picked = null
      this.activeEndpoint = selected.endpoint.address
      try {
        await logical.migrateTo(
          selected.client,
          directPathForEndpoint(selected.endpoint.address),
          12_000,
          () => this.stopped
        )
      } catch (error) {
        this.activeEndpoint = previousEndpoint
        throw error
      }
      this.retryIndex = 0
      this.probeCursor = 0
      this.deps.onSelected?.(selected.endpoint.address)
      await this.remember(selected.endpoint.address)
    } catch {
      // A dead route or a superseded cutover leaves the next endpoint for the retry below.
      this.retryIndex += 1
    } finally {
      picked?.client.close()
      this.selection = null
      if (!this.stopped && logical.getState() !== 'connected') {
        this.schedule(this.retryDelayMs())
      }
    }
  }

  private isUndialable(address: string): boolean {
    return isLinkLocalEndpoint(address)
  }

  private async remember(endpoint: string): Promise<void> {
    try {
      await (this.deps.recordGoodEndpoint ?? recordHostGoodEndpoint)(this.deps.hostId, endpoint)
    } catch {
      // A lost memory only costs the next cold start one extra failed probe.
    }
  }
}
