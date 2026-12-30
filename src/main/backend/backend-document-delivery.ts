import { serialize } from 'node:v8'
import type { BackendStreamFrame } from '#shared/backend/backend-terminal-port-contract'

const MAX_UNCONFIRMED_BYTES = 8 * 1024 * 1024

export class BackendDocumentDelivery {
  private sent = 0
  private confirmed = 0
  private readonly lifetime = new AbortController()
  readonly signal = this.lifetime.signal

  constructor(private readonly post: (frame: BackendStreamFrame) => boolean) {}

  confirm(total: unknown): void {
    if (typeof total === 'number' && total > this.confirmed && total <= this.sent) {
      this.confirmed = total
    }
  }

  close(): void {
    this.lifetime.abort()
  }

  readonly send = (
    frame: BackendStreamFrame,
    policy: 'unlimited' | 'snapshot' | 'update' = 'unlimited'
  ): boolean => {
    if (this.signal.aborted) {
      return false
    }
    // A synchronous video replay must not spend the chat and remote terminal budget.
    if (
      frame.t === 'push' &&
      (frame.c === 'emulator:videoStreamFrame' || frame.c === 'emulator:frameStreamFrame')
    ) {
      return this.post(frame)
    }
    const size = serialize(frame).byteLength
    // An opening snapshot may itself exceed the budget. Let it through on an empty port.
    if (
      policy !== 'unlimited' &&
      (this.sent !== this.confirmed || policy !== 'snapshot') &&
      this.sent - this.confirmed + size > MAX_UNCONFIRMED_BYTES
    ) {
      return false
    }
    const bytes = this.sent + size
    if (!this.post({ ...frame, bytes })) {
      return false
    }
    this.sent = bytes
    return true
  }
}
