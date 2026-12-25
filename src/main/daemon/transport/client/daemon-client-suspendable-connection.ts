import type { Socket } from 'node:net'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonControlCapabilities } from './daemon-client-hello-handshake'
import { DaemonClientListeners } from './daemon-client-listener-registry'
import { DaemonPendingRequests } from './daemon-client-pending-requests'
import {
  mayRefuseWhileSuspended,
  SuspendedDaemonConnection
} from './daemon-client-suspended-connection'

/** The connection a `DaemonClient` holds, and how it outlives a respawn check. */
export abstract class SuspendableDaemonConnection {
  abstract readonly socketPath: string
  protected controlSocket: Socket | null = null
  protected streamSocket: Socket | null = null
  protected connected = false
  protected disconnectArmed = false
  protected daemonIdentity: DaemonEndpointIdentity | null = null
  protected authenticatedStartKey: Buffer | null = null
  protected controlCapabilities: DaemonControlCapabilities | null = null
  protected observedAuthenticatedDisconnect = false
  protected cleanupSocketListeners: (() => void) | null = null
  protected suspended: SuspendedDaemonConnection | null = null
  protected pendingRequests = new DaemonPendingRequests()
  protected connectionClosedListeners = new DaemonClientListeners<(explicit: boolean) => void>()
  /** Run after each completed hello; `getDaemonIdentity()` then names the daemon start it reached. */
  readonly connectedListeners = new DaemonClientListeners<() => void>()

  protected abstract resetTransport(explicit?: boolean): void
  protected abstract assertConnectionAttemptCurrent(attemptGeneration: number): void
  protected abstract requestOn<T>(
    socket: Socket,
    type: string,
    payload: unknown,
    timeoutMs: number
  ): Promise<T>

  /**
   * `disconnect` for a daemon that may only be slow: requests fail alike, but the stream runs on, and a
   * reconnect that reaches the same daemon resumes the connection. False when nothing can be suspended.
   */
  suspend(onDiscarded: () => void): boolean {
    if (this.suspended) {
      return true
    }
    const { controlSocket, streamSocket, daemonIdentity: identity } = this
    const canSuspend = this.connected && controlSocket && streamSocket && identity
    // Bytes still queued here would reach the daemon after their request was reported as refused.
    if (
      !canSuspend ||
      controlSocket.writableLength > 0 ||
      !this.pendingRequests.rejectAllForSuspend()
    ) {
      return false
    }
    this.suspended = new SuspendedDaemonConnection(
      {
        controlSocket,
        streamSocket,
        identity,
        startKey: this.authenticatedStartKey,
        capabilities: this.controlCapabilities,
        releaseListeners: this.cleanupSocketListeners
      },
      () => {
        this.suspended = null
        this.pendingRequests.rejectAll('Disconnected')
        this.connectionClosedListeners.eachIsolated((listener) => listener(true))
        onDiscarded()
      }
    )
    this.controlSocket = this.streamSocket = null
    this.authenticatedStartKey = this.cleanupSocketListeners = null
    this.resetTransport()
    return true
  }

  isSuspended = (): boolean => this.suspended !== null
  discardSuspended = (): void => this.suspended?.discard()

  protected noteRefusal(type: string, payload: unknown): void {
    if (!mayRefuseWhileSuspended(type, payload)) {
      this.discardSuspended()
    }
  }

  protected async resumeSuspended(
    hello: { token: string; protocolVersion: number },
    remainingMs: () => number,
    attemptGeneration: number
  ): Promise<boolean> {
    const suspended = this.suspended
    const isSame = await suspended?.reachesSameDaemon(
      { ...hello, socketPath: this.socketPath },
      remainingMs,
      (socket, timeoutMs) => this.requestOn(socket, 'ping', undefined, timeoutMs)
    )
    this.assertConnectionAttemptCurrent(attemptGeneration)
    if (!suspended || !isSame) {
      suspended?.discard()
      return false
    }
    const connection = suspended.take()
    this.suspended = null
    this.controlSocket = connection.controlSocket
    this.streamSocket = connection.streamSocket
    this.cleanupSocketListeners = connection.releaseListeners
    this.daemonIdentity = connection.identity
    this.authenticatedStartKey = connection.startKey
    this.controlCapabilities = connection.capabilities
    this.connected = this.disconnectArmed = true
    this.observedAuthenticatedDisconnect = false
    this.connectedListeners.eachIsolated((listener) => listener())
    return true
  }
}
