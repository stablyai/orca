import {
  defaultCancelTimer,
  defaultScheduleTimer,
  type ScheduleTimer
} from '../../platform/timer-scheduler'

export const LIVENESS_IDLE_MS = 20_000
export const LIVENESS_PROBE_TIMEOUT_MS = 8_000
export const MISSED_PROBE_LIMIT = 3
export const LIVENESS_REQUEST_ID_PREFIX = 'mobile-liveness-'
// One miss ends a session already suspected dead; long enough for radio wake and TCP retransmit before redial.
export const DECISIVE_PROBE_TIMEOUT_MS = 4_000
// LAN replies in <50ms; bound half-open post-background LAN sockets well inside the 5s calm window.
export const LAN_RESUME_PROBE_TIMEOUT_MS = 1_500

// Older desktops ignore the probe flag and answer the full status; either reply proves liveness.
export function livenessProbeFrame(id: string): { id: string; method: string; params: object } {
  return { id, method: 'status.get', params: { probe: true } }
}

declare const rpcSessionIdentityBrand: unique symbol

/** Opaque per-session token; only ever compared by reference. */
export type RpcSessionIdentity = object & { readonly [rpcSessionIdentityBrand]?: never }

type WatchdogOptions = {
  transport: 'direct' | 'relay'
  sendProbe: (identity: RpcSessionIdentity, id: string) => boolean
  terminate: (identity: RpcSessionIdentity) => void
  onTimeout?: (evidence: LivenessTimeoutEvidence) => void
  // A probe reply can queue behind a large reply or stream backlog, so tolerant misses don't count while the link is busy.
  isLinkBusy?: (framesArrivedDuringProbe: boolean, silentMs: number) => boolean
  idleProbeMs?: number | null
  probeTimeoutMs?: number
  missedProbeLimit?: number
  voluntaryProbeMinIntervalMs?: number
  now?: () => number
  setTimer?: ScheduleTimer
  clearTimer?: typeof clearTimeout
}

export type LivenessTimeoutEvidence = {
  transport: 'direct' | 'relay'
  reason: 'probe-send-failed' | 'probe-timeout'
  missedProbes: number
  missedProbeLimit: number
  lastInboundAgeMs: number
}

export class RpcSessionLivenessWatchdog {
  private identity: RpcSessionIdentity | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private probeId: string | null = null
  private probeSequence = 0
  private activeDecisiveTimeoutMs: number | null = null
  private activeDecisiveMissedLimit = 1
  private missedProbes = 0
  private lastInboundAt = 0
  private lastVoluntaryProbeAt: number | null = null
  private lastDecisiveProbeAt: number | null = null
  private readonly idleProbeMs: number | null
  private readonly probeTimeoutMs: number
  private readonly missedProbeLimit: number
  private readonly voluntaryProbeMinIntervalMs: number
  private readonly now: () => number
  private readonly setTimer: ScheduleTimer
  private readonly clearTimer: typeof clearTimeout

  constructor(private readonly options: WatchdogOptions) {
    this.idleProbeMs = options.idleProbeMs === undefined ? LIVENESS_IDLE_MS : options.idleProbeMs
    this.probeTimeoutMs = options.probeTimeoutMs ?? LIVENESS_PROBE_TIMEOUT_MS
    this.missedProbeLimit = options.missedProbeLimit ?? MISSED_PROBE_LIMIT
    this.voluntaryProbeMinIntervalMs = options.voluntaryProbeMinIntervalMs ?? 0
    this.now = options.now ?? Date.now
    this.setTimer = options.setTimer ?? defaultScheduleTimer
    this.clearTimer = options.clearTimer ?? defaultCancelTimer
  }

  start(identity: RpcSessionIdentity): void {
    this.resetSession(identity, this.now())
    this.armIdle(identity)
  }

  // Wall-clock evidence survives JS suspension; initialized at start and refreshed only by authenticated frames.
  getLastInboundAt = (): number => this.lastInboundAt

  noteAuthenticatedInbound(identity: RpcSessionIdentity): void {
    if (this.identity === identity) {
      this.lastInboundAt = this.now()
    }
  }

  noteProbeReply(identity: RpcSessionIdentity, id: string): void {
    if (this.identity === identity && this.probeId === id) {
      this.settleProbe(identity)
    }
  }

  // A decisive probe ends the session quickly when suspension or a network handoff may have killed the link.
  probeNow = (
    identity: RpcSessionIdentity,
    decisiveTimeoutMs: number | null = null,
    decisiveMissedLimit = 1
  ): void => this.requestProbe(identity, decisiveTimeoutMs, false, decisiveMissedLimit)

  // A distinct background stay invalidates recent health evidence, but not an already running deadline.
  probeAfterBackground = (
    identity: RpcSessionIdentity,
    decisiveTimeoutMs = DECISIVE_PROBE_TIMEOUT_MS,
    decisiveMissedLimit = 1
  ): void => this.requestProbe(identity, decisiveTimeoutMs, true, decisiveMissedLimit)

  private requestProbe(
    identity: RpcSessionIdentity,
    decisiveTimeoutMs: number | null,
    afterBackground = false,
    decisiveMissedLimit = 1
  ): void {
    const decisive = decisiveTimeoutMs !== null
    if (this.identity !== identity) {
      return
    }
    const decisiveRunning = this.activeDecisiveTimeoutMs !== null
    if (this.probeId !== null && (!decisive || decisiveRunning)) {
      // Returning from background tightens an active multi-strike or slower network check.
      if (afterBackground && decisiveRunning) {
        this.activeDecisiveMissedLimit = Math.min(
          this.activeDecisiveMissedLimit,
          decisiveMissedLimit
        )
        if (decisiveTimeoutMs !== null && decisiveTimeoutMs < this.activeDecisiveTimeoutMs!) {
          this.startProbe(identity, decisiveTimeoutMs, this.activeDecisiveMissedLimit)
        }
      }
      return
    }
    const now = this.now()
    const minIntervalMs = decisive
      ? Math.min(this.voluntaryProbeMinIntervalMs, decisiveTimeoutMs)
      : this.voluntaryProbeMinIntervalMs
    const lastProbeAt = decisive ? this.lastDecisiveProbeAt : this.lastVoluntaryProbeAt
    const recentAt =
      !decisive && this.lastInboundAt > 0
        ? Math.max(this.lastInboundAt, lastProbeAt ?? 0)
        : lastProbeAt
    const recent = recentAt !== null && now >= recentAt && now - recentAt < minIntervalMs
    if (!afterBackground && this.probeId === null && recent) {
      if (decisive) {
        this.clearActiveTimer()
        this.timer = this.setTimer(
          () => {
            this.timer = null
            this.requestProbe(identity, decisiveTimeoutMs, false, decisiveMissedLimit)
          },
          minIntervalMs - (now - recentAt)
        )
      }
      return
    }
    this.lastVoluntaryProbeAt = now
    if (decisive) {
      this.lastDecisiveProbeAt = now
      // A decisive check replacing an idle probe starts its own miss budget (e.g. Tailscale 2x4s roam).
      this.missedProbes = 0
    }
    this.startProbe(identity, decisiveTimeoutMs, decisiveMissedLimit)
  }

  // For a caller that stopped hearing back: a session heard from within the window is not suspect, no foreground rate limit applies, and a tolerant probe already running is cut short.
  probeCurrentDecisively(): void {
    const identity = this.identity
    const decisiveRunning = this.probeId !== null && this.activeDecisiveTimeoutMs !== null
    if (
      identity &&
      !decisiveRunning &&
      this.now() - this.lastInboundAt >= DECISIVE_PROBE_TIMEOUT_MS
    ) {
      this.startProbe(identity, DECISIVE_PROBE_TIMEOUT_MS)
    }
  }

  stop(identity: RpcSessionIdentity): void {
    if (this.identity === identity) {
      this.resetSession(null, 0)
    }
  }

  private resetSession(identity: RpcSessionIdentity | null, lastInboundAt: number): void {
    this.clearActiveTimer()
    this.identity = identity
    this.probeId = this.activeDecisiveTimeoutMs = null
    this.missedProbes = 0
    this.lastInboundAt = lastInboundAt
    this.lastVoluntaryProbeAt = this.lastDecisiveProbeAt = null
  }

  private settleProbe(identity: RpcSessionIdentity): void {
    this.missedProbes = 0
    this.probeId = null
    this.armIdle(identity)
  }

  private armIdle(identity: RpcSessionIdentity, delayMs = this.idleProbeMs): void {
    this.clearActiveTimer()
    if (delayMs === null) {
      return
    }
    this.timer = this.setTimer(() => {
      this.timer = null
      if (this.identity !== identity) {
        return
      }
      const idleMs = this.now() - this.lastInboundAt
      if (this.idleProbeMs !== null && idleMs < this.idleProbeMs) {
        this.armIdle(identity, Math.max(1, this.idleProbeMs - Math.max(0, idleMs)))
      } else {
        this.startProbe(identity)
      }
    }, delayMs)
  }

  private startProbe(
    identity: RpcSessionIdentity,
    decisiveTimeoutMs: number | null = null,
    decisiveMissedLimit = 1
  ): void {
    if (this.identity !== identity) {
      return
    }
    this.clearActiveTimer()
    this.probeId = `${LIVENESS_REQUEST_ID_PREFIX}${++this.probeSequence}`
    this.activeDecisiveTimeoutMs = decisiveTimeoutMs
    this.activeDecisiveMissedLimit = decisiveMissedLimit
    const sentAt = this.now()
    let sent = false
    try {
      sent = this.options.sendProbe(identity, this.probeId)
    } catch {
      sent = false
    }
    if (!sent) {
      this.terminateCurrent(identity, 'probe-send-failed')
      return
    }
    this.timer = this.setTimer(
      () => this.handleProbeTimeout(identity, sentAt, decisiveTimeoutMs),
      decisiveTimeoutMs ?? this.probeTimeoutMs
    )
  }

  private handleProbeTimeout(
    identity: RpcSessionIdentity,
    sentAt: number,
    decisiveTimeoutMs: number | null
  ): void {
    this.timer = null
    if (this.identity !== identity) {
      return
    }
    const timeoutMs = decisiveTimeoutMs ?? this.probeTimeoutMs
    const elapsedMs = this.now() - sentAt
    // Keep at least 2s of JS-stall slack so shorter LAN resume probes are not discarded on hydration stalls.
    if (elapsedMs < 0 || elapsedMs > Math.max(timeoutMs * 1.5, timeoutMs + 2_000)) {
      console.log('[net] activity-probe unfair window skipped', {
        transport: this.options.transport,
        elapsedMs,
        timeoutMs
      })
      this.startProbe(identity, decisiveTimeoutMs, this.activeDecisiveMissedLimit)
      return
    }
    // Frames heard within the window prove the link alive; on a slow link the reply queues behind them (#42588).
    if (decisiveTimeoutMs !== null && this.lastInboundAt > sentAt) {
      const heardAt = this.lastInboundAt
      // A slow relay pauses between frames; a direct path that stutters is better redialed soon.
      this.missedProbes = this.options.transport === 'relay' ? 0 : this.missedProbes
      this.timer = this.setTimer(
        () => this.handleProbeTimeout(identity, heardAt, decisiveTimeoutMs),
        Math.max(1, heardAt + decisiveTimeoutMs - this.now())
      )
      return
    }
    if (
      decisiveTimeoutMs === null &&
      this.options.isLinkBusy?.(this.lastInboundAt > sentAt, this.now() - this.lastInboundAt)
    ) {
      this.settleProbe(identity)
      return
    }
    this.missedProbes += 1
    const missedProbeLimit =
      decisiveTimeoutMs === null ? this.missedProbeLimit : this.activeDecisiveMissedLimit
    if (this.missedProbes >= missedProbeLimit) {
      this.terminateCurrent(identity, 'probe-timeout', missedProbeLimit)
      return
    }
    console.log('[net] activity-probe timeout tolerated', {
      transport: this.options.transport,
      missedProbes: this.missedProbes,
      missedProbeLimit
    })
    this.startProbe(identity, decisiveTimeoutMs, this.activeDecisiveMissedLimit)
  }

  private terminateCurrent(
    identity: RpcSessionIdentity,
    reason: LivenessTimeoutEvidence['reason'],
    missedProbeLimit = this.missedProbeLimit
  ): void {
    if (this.identity !== identity) {
      return
    }
    this.clearActiveTimer()
    this.identity = null
    this.probeId = null
    console.log('[net] activity-probe TIMEOUT — forcing reconnect', {
      transport: this.options.transport,
      missedProbes: this.missedProbes,
      missedProbeLimit
    })
    this.options.onTimeout?.({
      transport: this.options.transport,
      reason,
      missedProbes: this.missedProbes,
      missedProbeLimit,
      lastInboundAgeMs: Math.max(0, this.now() - this.lastInboundAt)
    })
    this.options.terminate(identity)
  }

  private clearActiveTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer)
      this.timer = null
    }
  }
}
