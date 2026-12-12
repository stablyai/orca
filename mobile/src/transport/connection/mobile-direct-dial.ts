import { routeDialWindow } from '../../../../src/shared/remote-runtime/routes/route-dial'
import {
  routeCandidates,
  type RoutePreferences
} from '../../../../src/shared/remote-runtime/routes/route-preferences'

import { hostStatusProbe, readProbedHostStatus } from './host-status-probe-operations'
import { evaluateCompat } from './protocol-compat'
import type { RpcResponse } from '../rpc/rpc-wire-types'

type DialSource = {
  paired: string
  prefs: RoutePreferences
  readonly pendingWrite?: Promise<void>
  noteAttempt: (
    id: string | null,
    failedEndpoint?: string,
    problem?: 'unreachable' | 'trust'
  ) => void
}

/** One cursor per physical client. Only the existing RPC reconnect schedule owns a timer. */
export class MobileDirectDial {
  private readonly tried = new Set<string>()
  private quick = true
  private connected = false
  private candidate: { id: string; endpoint: string; revision: number } | null = null
  private probing = false
  private tokenRetry = false
  private rejected = false
  incompatible = false
  unverified = false

  constructor(
    private readonly source: DialSource,
    private readonly initial?: string,
    private readonly initialTimeoutMs?: number
  ) {
    this.probing = !!initial
  }

  get holdsRelay(): boolean {
    return (
      this.rejected ||
      this.incompatible ||
      !!this.source.prefs.pinnedId ||
      (!this.connected && this.quick && this.source.prefs.routes.length > 1)
    )
  }

  begin(): { endpoint: string; timeoutMs?: number } {
    this.unverified = false
    this.tokenRetry = false
    if (this.probing && this.initial) {
      return { endpoint: this.initial, timeoutMs: this.initialTimeoutMs }
    }
    const candidates = routeCandidates(this.source.prefs)
    const locked = this.rejected || this.incompatible ? this.candidate?.id : undefined
    const next =
      candidates.find((r) => r.id === locked) ??
      candidates.find((r) => !this.tried.has(r.id)) ??
      candidates[0]!
    const endpoint = next.url ?? this.source.paired
    this.candidate = { id: next.id, endpoint, revision: this.source.prefs.revision }
    this.source.noteAttempt(next.id)
    return { endpoint, timeoutMs: routeDialWindow(endpoint, candidates.length, this.quick) }
  }

  accepts(endpoint: string): boolean {
    if (this.probing) {
      return true
    }
    return (
      !this.source.pendingWrite &&
      this.candidate?.endpoint === endpoint &&
      this.candidate?.revision === this.source.prefs.revision &&
      routeCandidates(this.source.prefs).some((r) => (r.url ?? this.source.paired) === endpoint)
    )
  }

  // A different computer at a saved address cannot revoke the original pairing.
  readonly rejectUnverifiedRoute = (): boolean => {
    this.unverified = this.probing || this.source.prefs.routes.length > 1
    return this.unverified
  }

  // An explicit refusal belongs to the pairing. Never move it to a different address or Relay.
  refused(): boolean {
    this.rejected = true
    if (!this.probing) {
      this.source.noteAttempt(null)
    }
    return this.probing
  }

  readonly retryWithToken = (): void => {
    this.tokenRetry = true
  }

  readonly canRetryProbe = (): boolean => this.tokenRetry

  /** Only the owner of the still-current socket can commit this compatibility verdict. */
  readonly checkStatus = async (
    send: (method: string, params: unknown) => Promise<RpcResponse>
  ): Promise<boolean> => {
    // Manual probes check the same full status before cutover. Single-address clients keep their original handshake.
    if (this.probing) {
      return false
    }
    if (!this.incompatible && this.source.prefs.routes.length === 1) {
      await this.source.pendingWrite
      return false
    }
    const reply = await send(hostStatusProbe.operation.method, {})
    const status = readProbedHostStatus(reply)?.status
    if (!status) {
      throw new Error('No readable host status')
    }
    await this.source.pendingWrite
    return (
      evaluateCompat({
        desktopProtocolVersion: status.protocolVersion,
        desktopMinCompatibleMobileVersion: status.minCompatibleMobileVersion
      }).kind === 'blocked'
    )
  }

  authenticated(incompatible = false): void {
    this.incompatible = incompatible
    this.rejected = false
    this.probing = false
    this.connected = true
    this.tried.clear()
    this.quick = true
  }

  /** True advances within a round, false consumes one ordinary backoff step. */
  advance(): boolean {
    if (this.tokenRetry) {
      return true
    }
    if (this.probing || this.rejected || this.incompatible) {
      return false
    }
    const candidates = routeCandidates(this.source.prefs)
    if (this.connected) {
      this.connected = false
      this.candidate = null
      return candidates.length > 1
    }
    const failed = this.candidate
    if (failed && failed.revision !== this.source.prefs.revision) {
      this.tried.clear()
      this.source.noteAttempt(null)
      return true
    }
    if (
      failed &&
      candidates.some(
        (r) => r.id === failed.id && (r.url ?? this.source.paired) === failed.endpoint
      )
    ) {
      this.tried.add(failed.id)
    }
    this.source.noteAttempt(null, failed?.endpoint, this.unverified ? 'trust' : 'unreachable')
    if (candidates.some((r) => !this.tried.has(r.id))) {
      return true
    }
    this.tried.clear()
    this.quick = false
    return false
  }
}
