import {
  parseTerminalStartFailure,
  terminalStartError
} from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  decodeDaemonResponseError
} from '../../protocol/daemon-errors'
import type { RpcResponse } from '../../protocol/daemon-rpc-contract'

import { addNodePtyRecoveryHint } from '../../pty-subprocess/node-pty-error-hints'

export type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  cancelDeadline: () => void
  /** Has the daemon drop a create it may still run, as it does when the connection closes. */
  cancelCreate?: () => void
  /** The daemon keeps this until the connection closes, so it cannot outlive a suspend. */
  heldByConnection?: boolean
}

export class DaemonPendingRequests {
  private requests = new Map<string, PendingRequest>()

  get size(): number {
    return this.requests.size
  }

  add(id: string, pending: PendingRequest): void {
    this.requests.set(id, pending)
  }

  drop(id: string): void {
    this.requests.delete(id)
  }

  settle(response: RpcResponse): void {
    if (response.id) {
      const pending = this.requests.get(response.id)
      if (pending) {
        this.requests.delete(response.id)
        pending.cancelDeadline()
        if (response.ok) {
          pending.resolve(response.payload)
        } else {
          const failure = parseTerminalStartFailure(response.terminalStartFailure)
          const decoded = failure
            ? terminalStartError(response.error, failure.cause, failure.incarnationId)
            : decodeDaemonResponseError(response.error)
          pending.reject(
            decoded instanceof DaemonProtocolError
              ? new DaemonProtocolError(addNodePtyRecoveryHint(response.error))
              : decoded
          )
        }
      }
    }
  }

  /** Rejects as a disconnect does, on a connection that stays open; false when that needs a real one. */
  rejectAllForSuspend(): boolean {
    const pending = [...this.requests.values()]
    if (pending.some((request) => request.heldByConnection)) {
      return false
    }
    pending.forEach((request) => request.cancelCreate?.())
    this.rejectAll('Disconnected')
    return true
  }

  // Keep transport failures distinct from refusal replies: only the former may tear down shared sockets.
  rejectAll(reason: string): void {
    for (const [id, pending] of this.requests) {
      pending.cancelDeadline()
      pending.reject(new DaemonConnectionLostError(reason))
      this.requests.delete(id)
    }
  }
}
