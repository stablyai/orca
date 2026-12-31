import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-adapter-options'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

export class DaemonRouterRetirement {
  admissionClosed = false
  spawnInFlight = 0
  private retirementAttempted = false
  private retired = false
  private idleRetirement: {
    expected: ReadonlyMap<DaemonPtyAdapter, string | null> | undefined
    canDispatch: (() => boolean) | undefined
    request: Promise<DaemonIdleRetirementResult>
    releaseRequested: boolean
  } | null = null

  constructor(private readonly allAdapters: () => DaemonPtyAdapter[]) {}

  /** Reopens a fence left by an attempt that did not retire every generation. */
  releaseFence(): void {
    if (this.retired) {
      return
    }
    if (this.idleRetirement) {
      // A newer caller can refuse before the in-flight dispatch settles.
      this.idleRetirement.releaseRequested = true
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
    const pending = this.idleRetirement
    if (pending) {
      if (
        canDispatch !== pending.canDispatch ||
        expected?.size !== pending.expected?.size ||
        (expected &&
          [...expected].some(
            ([adapter, instance]) => pending.expected?.get(adapter) !== instance
          )) ||
        canDispatch?.() === false
      ) {
        return { state: 'unverifiable' }
      }
      const result = await pending.request
      return result.state === 'retiring' && canDispatch?.() === false
        ? { state: 'unverifiable' }
        : result
    }
    this.admissionClosed = true
    const cohort = expected && new Map(expected)
    const request = this.finishIdleRetirementRequest(cohort, canDispatch).finally(() => {
      const pending = this.idleRetirement
      if (pending?.request === request) {
        this.idleRetirement = null
        if (pending.releaseRequested) {
          this.releaseFence()
        }
      }
    })
    this.idleRetirement = { expected: cohort, canDispatch, request, releaseRequested: false }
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
      const current = this.allAdapters()
      const counted = new Set(adapters)
      if (
        current.length !== counted.size ||
        current.some((adapter) => {
          if (!counted.has(adapter) || !adapter.hasRetiredForIdle()) {
            return true
          }
          if (!expected) {
            return false
          }
          const identity =
            adapter.getLatestObservedDaemonIdentity?.() ??
            adapter.getDaemonIdentity() ??
            adapter.getLastAuthenticatedDaemonIdentity()
          return identity?.launchNonce !== expected.get(adapter)
        })
      ) {
        return { state: 'unverifiable' }
      }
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
