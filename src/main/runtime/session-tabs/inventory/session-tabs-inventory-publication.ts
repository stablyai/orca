import type { RuntimeGraphStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type SessionTabsInventoryPublicationHost = {
  getGraphStatus(): RuntimeGraphStatus
  getRendererGraphEpoch(): number
}

/** Which renderer graph epoch has published its session tabs, and who is waiting for one. */
export class SessionTabsInventoryPublication {
  private publishedEpoch: number | null = null
  private readonly waiters = new Set<() => void>()

  constructor(private readonly host: SessionTabsInventoryPublicationHost) {}

  getAuthoritativeEpoch(): number | null {
    return this.host.getGraphStatus() === 'ready' &&
      this.publishedEpoch === this.host.getRendererGraphEpoch()
      ? this.host.getRendererGraphEpoch()
      : null
  }

  wasPublishedAt(epoch: number): boolean {
    return this.publishedEpoch === epoch
  }

  markPublished(): void {
    if (this.publishedEpoch === this.host.getRendererGraphEpoch()) {
      return
    }
    this.publishedEpoch = this.host.getRendererGraphEpoch()
    for (const publish of Array.from(this.waiters)) {
      publish()
    }
  }

  withdraw(): void {
    this.publishedEpoch = null
  }

  onPublished(listener: () => void): () => void {
    this.waiters.add(listener)
    return () => this.waiters.delete(listener)
  }

  waitUntilPublished(signal?: AbortSignal): Promise<void> {
    if (this.getAuthoritativeEpoch() !== null) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        this.waiters.delete(onPublished)
        signal?.removeEventListener('abort', onAbort)
      }
      const onPublished = (): void => {
        cleanup()
        resolve()
      }
      const onAbort = (): void => {
        cleanup()
        reject(new Error('client_disconnected'))
      }
      this.waiters.add(onPublished)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        onAbort()
      } else if (this.getAuthoritativeEpoch() !== null) {
        onPublished()
      }
    })
  }
}
