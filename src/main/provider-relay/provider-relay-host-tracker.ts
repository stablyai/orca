import type { DaemonClient } from '../daemon/transport/client/daemon-client'

type HostStoppableSink = {
  hostStopped: () => void
}

type ConnectedListenerSource =
  | { add: (listener: () => void) => () => void }
  | { add: (listener: () => void) => unknown; delete: (listener: () => void) => unknown }

function subscribeConnected(
  listeners: ConnectedListenerSource | undefined,
  onConnected: () => void
): (() => void) | null {
  if (!listeners) {
    return null
  }
  if ('delete' in listeners) {
    listeners.add(onConnected)
    return () => {
      listeners.delete(onConnected)
    }
  }
  const dispose = listeners.add(onConnected)
  return typeof dispose === 'function' ? dispose : null
}

/** Tracks each relay's daemon start (`launchNonce`) and stops stale sinks on replacement hello. */
export class ProviderRelayHostTracker {
  private readonly sinkInstances = new Map<string, string>()
  private stopConnected: (() => void) | null = null
  /** Kept across disconnects (client clears identity before notifying) for fallback PID checks. */
  private lastDaemonPid: number | null = null

  constructor(private readonly client: DaemonClient) {}

  get daemonPid(): number | null {
    return this.rememberDaemon()
  }

  get daemonInstance(): string | null {
    return this.client.getDaemonIdentity()?.launchNonce ?? null
  }

  rememberDaemon(): number | null {
    const pid = this.client.getDaemonIdentity()?.pid ?? null
    if (pid !== null) {
      this.lastDaemonPid = pid
    }
    return pid ?? this.lastDaemonPid
  }

  track(relayId: string, instance: string | null): void {
    if (instance) {
      this.sinkInstances.set(relayId, instance)
    } else {
      this.sinkInstances.delete(relayId)
    }
  }

  forget(relayId: string): void {
    this.sinkInstances.delete(relayId)
  }

  /** Captures owning host before reconnect; prefers `launchNonce` over reusable PIDs. */
  sameHostCheck(relayId: string): () => boolean {
    const ownerInstance = this.sinkInstances.get(relayId) ?? this.daemonInstance
    const daemonPid = this.daemonPid
    return () =>
      ownerInstance !== null
        ? this.daemonInstance === ownerInstance
        : this.daemonPid === daemonPid
  }

  watch(sinks: ReadonlyMap<string, HostStoppableSink>): void {
    if (this.stopConnected) {
      return
    }
    this.stopConnected = subscribeConnected(this.client.connectedListeners, () => {
      this.notifyReplacedHost(sinks)
    })
  }

  stop(): void {
    this.stopConnected?.()
    this.stopConnected = null
  }

  /** A hello from a new daemon start proves earlier relays are gone (e.g. after auto-respawn). */
  private notifyReplacedHost(sinks: ReadonlyMap<string, HostStoppableSink>): void {
    const nextInstance = this.daemonInstance
    if (!nextInstance) {
      return
    }
    const entries = [...sinks.entries()]
    for (const [relayId, sink] of entries) {
      if (sinks.get(relayId) !== sink) {
        continue
      }
      const ownerInstance = this.sinkInstances.get(relayId)
      if (ownerInstance !== undefined && ownerInstance !== nextInstance) {
        sink.hostStopped()
      }
    }
  }
}
