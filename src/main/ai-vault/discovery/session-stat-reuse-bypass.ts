import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionDiscoveredFile } from './session-discovery-stat-cache'

const MAX_DEFERRED_REUSED_FILES = 4_096

export type StatReuseBypassMatcher = (path: string) => boolean

type StatReuseBypassHooks = {
  deliver: (entries: readonly SessionDiscoveredFile[]) => void | Promise<void>
  flushDeliver: (entry: SessionDiscoveredFile) => void | Promise<void>
  queueBypassed: (path: string) => void | Promise<void>
  signal?: AbortSignal
}

/** Buffers reused stat hits while an async bypass matcher resolves, keeping directory walks non-blocking. */
export class StatReuseBypass {
  private resolved: boolean
  private matcher: StatReuseBypassMatcher | null = null
  private readonly deferred: SessionDiscoveredFile[] = []
  private readonly ready: Promise<void> | null

  constructor(
    bypassStatReuse: Promise<StatReuseBypassMatcher | null> | undefined,
    private readonly hooks: StatReuseBypassHooks
  ) {
    this.resolved = !bypassStatReuse
    const settle = (fn: StatReuseBypassMatcher | null): void => {
      this.matcher = fn
      this.resolved = true
    }
    this.ready = bypassStatReuse ? bypassStatReuse.then(settle, () => settle(null)) : null
  }

  clear(): void {
    this.deferred.length = 0
  }

  resolveReusable(
    reused: SessionDiscoveredFile | undefined,
    path: string
  ): SessionDiscoveredFile | undefined | Promise<SessionDiscoveredFile | undefined> {
    if (!reused) {
      return undefined
    }
    if (this.resolved || !this.ready) {
      return this.hooks.signal?.aborted || this.matcher?.(path) ? undefined : reused
    }
    return this.ready.then(() =>
      this.hooks.signal?.aborted || this.matcher?.(path) ? undefined : reused
    )
  }

  queueReused(reused: SessionDiscoveredFile): void | Promise<void> {
    if (!this.resolved) {
      this.deferred.push(reused)
      return this.deferred.length >= MAX_DEFERRED_REUSED_FILES ? this.drain() : undefined
    }
    return this.matcher?.(reused.file.path)
      ? this.hooks.queueBypassed(reused.file.path)
      : this.hooks.flushDeliver(reused)
  }

  async drain(): Promise<void> {
    if (this.deferred.length === 0) {
      return
    }
    await this.waitReady()
    const kept: SessionDiscoveredFile[] = []
    const bypassed: string[] = []
    for (const entry of this.deferred.splice(0)) {
      if (this.matcher?.(entry.file.path)) {
        bypassed.push(entry.file.path)
      } else {
        kept.push(entry)
      }
    }
    if (kept.length > 0) {
      await this.hooks.deliver(kept)
    }
    for (const path of bypassed) {
      const flushed = this.hooks.queueBypassed(path)
      if (flushed) {
        await flushed
      }
    }
  }

  private async waitReady(): Promise<void> {
    throwIfAiVaultScanCancelled(this.hooks.signal)
    if (!this.resolved && this.ready) {
      await this.ready
      throwIfAiVaultScanCancelled(this.hooks.signal)
    }
  }
}
