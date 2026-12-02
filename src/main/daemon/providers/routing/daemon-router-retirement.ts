import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

export class DaemonRouterRetirement {
  admissionClosed = false
  spawnInFlight = 0
  private retirementAttempted = false
  private retired = false
  private idleRetirementPromise: Promise<DaemonIdleRetirementResult> | null = null

  constructor(private readonly allAdapters: () => DaemonPtyAdapter[]) {}

  /** Reopens a fence left by an attempt that did not retire every generation. */
  releaseFence(): void {
    if (this.idleRetirementPromise || this.retired) {
      return
    }
    this.admissionClosed = false
    for (const adapter of this.allAdapters()) {
      adapter.releaseIdleRetirementFence()
    }
  }

  async requestIdleRetirement(
    expected?: ReadonlyMap<DaemonPtyAdapter, string | null>,
    canDispatch?: () => boolean
  ): Promise<DaemonIdleRetirementResult> {
    if (this.idleRetirementPromise) {
      return this.idleRetirementPromise
    }
    this.admissionClosed = true
    const request = this.finishIdleRetirementRequest(expected, canDispatch).finally(() => {
      if (this.idleRetirementPromise === request) {
        this.idleRetirementPromise = null
      }
    })
    this.idleRetirementPromise = request
    return request
  }

  private async finishIdleRetirementRequest(
    expected: ReadonlyMap<DaemonPtyAdapter, string | null> | undefined,
    canDispatch?: () => boolean
  ): Promise<DaemonIdleRetirementResult> {
    const adapters = this.allAdapters()
    if (this.spawnInFlight > 0) {
      this.admissionClosed = this.retirementAttempted
      return { state: 'busy', liveSessions: null }
    }
    if (adapters.some((adapter) => adapter.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION)) {
      this.admissionClosed = this.retirementAttempted
      return { state: 'unsupported' }
    }
    const inventories = await Promise.allSettled(
      adapters.map((adapter) => adapter.listSessionsAndRelays())
    )
    if (inventories.some((inventory) => inventory.status === 'rejected')) {
      this.admissionClosed = this.retirementAttempted
      return { state: 'unverifiable' }
    }
    // Each adapter's inventory lists live sessions only; its chat relays end with it too.
    const liveSessions = inventories.reduce(
      (count, inventory) =>
        count +
        (inventory.status === 'fulfilled'
          ? inventory.value.sessions.length + inventory.value.liveRelays
          : 0),
      0
    )
    if (liveSessions > 0) {
      this.admissionClosed = this.retirementAttempted
      return {
        state: 'busy',
        liveSessions,
        ...(!this.retirementAttempted ? { admissionReopened: true as const } : {})
      }
    }
    if (
      (canDispatch && !canDispatch()) ||
      (expected &&
        (adapters.length !== expected.size ||
          adapters.some(
            (adapter) =>
              !expected.get(adapter) ||
              expected.get(adapter) !== adapter.getDaemonIdentity()?.launchNonce
          )))
    ) {
      this.admissionClosed = this.retirementAttempted
      return { state: 'unverifiable' }
    }
    this.retirementAttempted = true
    const results = await Promise.all(
      adapters.map((adapter) =>
        adapter.requestIdleRetirement(expected?.get(adapter) ?? undefined, canDispatch)
      )
    )
    if (results.every((result) => result.state === 'retiring')) {
      this.retired = true
      return { state: 'retiring' }
    }
    const refusedLiveSessions = results.reduce(
      (count, result) => count + (result.state === 'busy' ? (result.liveSessions ?? 0) : 0),
      0
    )
    if (refusedLiveSessions > 0) {
      return { state: 'busy', liveSessions: refusedLiveSessions }
    }
    return { state: 'unverifiable' }
  }
}
