import { advertisedLanEndpoints } from '../../host-catalog/host-direct-endpoint-refresh'
import { openAuthenticatedDirectEndpoint } from '../relay/mobile-direct-endpoint-probe'
import { directProbeTimeoutMsForEndpoint } from '../relay/mobile-direct-return-probe'
import { DIRECT_DIAL_GRACE_MS } from '../relay/mobile-relay-direct-grace-timer'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'

type DirectCandidate = { client: RpcClient; path: 'lan' | 'fallback' | 'tailscale' }

const GATEWAY_GRACE_MS = 2 * DIRECT_DIAL_GRACE_MS
const RETRY_WHILE_OFFLINE_MS = 15_000
const RECHECK_LAN_MS = 60_000
const MAX_LAN_DIALS_PER_ROUND = 3

export class MobileDirectFallback {
  private foreground = true
  private held = true
  private stopped = false
  private exhausted = false
  private resumeRelay: (() => void) | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private probing: { controller: AbortController; returning: boolean } | null = null
  private readonly unsubscribe: () => void
  private lanEndpoints: string[]
  private nextLan = 0

  constructor(
    private readonly logical: StableLogicalRpcClient,
    private preferredLan: string | null,
    private readonly remoteEndpoint: () => string,
    private readonly open: (endpoint: string) => RpcClient,
    private readonly remotePath: 'fallback' | 'tailscale' = 'fallback'
  ) {
    this.lanEndpoints = preferredLan ? [preferredLan] : []
    this.unsubscribe = logical.onStateChange(() => this.evaluate())
    this.evaluate()
  }

  updateLanEndpoints(endpoints: readonly string[]): boolean {
    const next = advertisedLanEndpoints(endpoints, this.preferredLan)
    if (
      next.length === this.lanEndpoints.length &&
      next.every((endpoint, index) => endpoint === this.lanEndpoints[index])
    ) {
      return false
    }
    this.lanEndpoints = next
    this.onNetworkMoved()
    return true
  }

  deferRelay(resume: () => void): boolean {
    if (this.exhausted || this.logical.getState() === 'auth-failed') {
      return false
    }
    this.resumeRelay = resume
    return true
  }

  async openBestDirect(signal: AbortSignal): Promise<DirectCandidate | null> {
    return (
      (await this.openLan(signal)) ??
      this.authenticate(this.remoteEndpoint(), signal, this.remotePath)
    )
  }

  setForeground(foreground: boolean): void {
    if (this.stopped || this.foreground === foreground) {
      return
    }
    this.foreground = foreground
    this.reset()
    this.nextLan = 0
    this.evaluate(true)
  }

  setHeld(held: boolean): void {
    if (this.stopped || this.held === held) {
      return
    }
    this.held = held
    if (this.logical.getState() === 'connected') {
      this.evaluate(true)
      return
    }
    if (!this.exhausted) {
      return
    }
    if (held) {
      this.exhausted = false
      this.schedule(0)
    } else {
      this.cancelProbe()
    }
  }

  onNetworkMoved(): void {
    if (!this.foreground) {
      return
    }
    const retryGateway =
      (this.probing !== null || this.exhausted) &&
      this.logical.getActivePath() === 'lan' &&
      this.logical.getState() === 'connecting'
    this.cancelProbe()
    this.exhausted = false
    this.nextLan = 0
    if (retryGateway) {
      this.schedule(0)
      return
    }
    this.evaluate(true)
  }

  onNetworkHint(): void {
    if (!this.probing && (this.exhausted || this.logical.getActivePath() === this.remotePath)) {
      this.onNetworkMoved()
    }
  }

  stop(): void {
    this.stopped = true
    this.foreground = false
    this.unsubscribe()
    this.reset()
  }

  private reset(): void {
    this.cancelProbe()
    this.resumeRelay = null
    this.exhausted = false
  }

  private cancelProbe(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.probing?.controller.abort()
    this.probing = null
  }

  private evaluate(refresh = false): void {
    const path = this.logical.getActivePath()
    const state = this.logical.getState()
    if (!this.foreground || path === 'relay' || state === 'auth-failed') {
      this.reset()
      return
    }
    if (state === 'connected') {
      const recheckLan = this.held && path === this.remotePath && this.lanEndpoints.length > 0
      if (recheckLan && this.probing?.returning) {
        this.exhausted = false
        this.resumeRelay = null
        return
      }
      this.reset()
      if (path === 'lan') {
        this.preferredLan = this.logical.getActiveEndpoint?.() ?? this.preferredLan
        this.nextLan = 0
      } else if (recheckLan) {
        this.schedule(refresh ? 0 : RECHECK_LAN_MS)
      }
      return
    }
    if (this.probing || this.exhausted) {
      return
    }
    if (state === 'disconnected' || state === 'reconnecting') {
      this.cancelProbe()
      this.schedule(0)
    } else if (this.timer === null) {
      this.schedule(path === this.remotePath ? GATEWAY_GRACE_MS : DIRECT_DIAL_GRACE_MS)
    }
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tryAlternate()
    }, delayMs)
  }

  private async openLan(signal: AbortSignal): Promise<DirectCandidate | null> {
    const candidates =
      this.logical.getActivePath() === 'lan'
        ? this.lanEndpoints.filter((endpoint) => endpoint !== this.preferredLan)
        : this.lanEndpoints
    const dials = Math.min(MAX_LAN_DIALS_PER_ROUND, candidates.length)
    for (let dial = 0; dial < dials && !signal.aborted; dial += 1) {
      const index = this.nextLan % candidates.length
      const candidate = await this.authenticate(candidates[index]!, signal)
      if (candidate) {
        return candidate
      }
      if (!signal.aborted) {
        this.nextLan = index + 1
      }
      if (this.logical.getState() !== 'connected') {
        break
      }
    }
    return null
  }

  private async authenticate(
    endpoint: string,
    signal: AbortSignal,
    path: DirectCandidate['path'] = 'lan'
  ): Promise<DirectCandidate | null> {
    const offline = this.logical.getState() !== 'connected'
    const pairedRecovery = offline && path === this.remotePath
    const generation = this.logical.getGeneration()
    const grace = path === 'lan' ? DIRECT_DIAL_GRACE_MS : GATEWAY_GRACE_MS
    const timeout = offline && !this.exhausted ? grace : directProbeTimeoutMsForEndpoint(endpoint)
    const open = () => this.open(endpoint)
    const client = await openAuthenticatedDirectEndpoint(open, timeout, signal, {
      redial: pairedRecovery ? 'until-timeout' : 'once',
      onPairingRejected: () => {
        if (
          pairedRecovery &&
          !this.stopped &&
          this.logical.getGeneration() === generation &&
          this.logical.getState() !== 'connected' &&
          this.remoteEndpoint() === endpoint
        ) {
          this.logical.setPairingRejected(true)
        }
      }
    })
    return client && { client, path }
  }

  private async tryAlternate(): Promise<void> {
    const controller = new AbortController()
    const generation = this.logical.getGeneration()
    const returning = this.logical.getActivePath() === this.remotePath
    this.probing = { controller, returning }
    const candidate = returning
      ? await this.openLan(controller.signal)
      : await this.openBestDirect(controller.signal)
    const stale = () => controller.signal.aborted || this.logical.getGeneration() !== generation
    if (candidate) {
      try {
        const superseded = () => stale() || candidate.client.getState() !== 'connected'
        await this.logical.migrateTo(candidate.client, candidate.path, undefined, superseded)
        return
      } catch {
        if (stale()) {
          return
        }
      }
    } else if (stale()) {
      return
    }
    this.probing = null
    if (this.logical.getState() === 'connected') {
      this.evaluate()
      return
    }
    this.exhausted = true
    if (this.held) {
      this.schedule(RETRY_WHILE_OFFLINE_MS)
    }
    const resume = this.resumeRelay
    this.resumeRelay = null
    resume?.()
  }
}
