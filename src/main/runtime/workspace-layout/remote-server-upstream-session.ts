// Single paired-server upstream layout.subscribe session: owns cache, window fanout, resync/backoff, and seq waiters.

import { hasRuntimeRpcErrorCode } from '../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import {
  isKnownWorkspaceLayoutFrameType,
  readWorkspaceLayoutStreamFrame
} from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import type { RemoteServerLayoutTransport } from './remote-server-layout-types'
import { RemoteServerWindowFanout } from './remote-server-window-fanout'

const REOPEN_DELAY_MS = 1_000
const REOPEN_DELAY_CAP_MS = 30_000
const RESYNC_BUDGET = 3
const REFUSAL_CODES = ['method_not_found', 'forbidden'] as const

type SeqWaiter = {
  readonly seq: number
  readonly resolve: () => void
  readonly timer: ReturnType<typeof setTimeout>
}

export class RemoteServerUpstreamSession {
  readonly cache: RemoteServerLayoutCache
  readonly fanout: RemoteServerWindowFanout
  pairingRevision: number
  private upstreamGen = 0
  private upstream: { close: () => void } | null = null
  private upstreamAbort: AbortController | null = null
  private reopenTimer: ReturnType<typeof setTimeout> | null = null
  private reopenDelay = REOPEN_DELAY_MS
  private resyncs = 0
  private storm = false
  private readonly seqWaiters: SeqWaiter[] = []

  constructor(
    readonly environmentId: string,
    pairingRevision: number,
    private readonly deps: {
      readonly getTransport: () => RemoteServerLayoutTransport | null
      readonly isActive: () => boolean
      readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare
      readonly logFailure: (what: string, error: unknown) => void
      readonly onRefused: () => void
      readonly onCommitted: () => void
    }
  ) {
    this.pairingRevision = pairingRevision
    this.cache = new RemoteServerLayoutCache(environmentId)
    this.fanout = new RemoteServerWindowFanout(this.cache, deps.shareForWindow, deps.logFailure)
  }

  ensureUpstream(): void {
    if (this.upstream || this.upstreamAbort || this.reopenTimer) {
      return
    }
    this.openUpstream()
  }

  reconnectNowIfIdle(): void {
    if (!this.upstream && !this.upstreamAbort && this.fanout.size > 0) {
      this.clearReopenTimer()
      this.openUpstream()
    }
  }

  restart(pairingRevision: number): void {
    this.pairingRevision = pairingRevision
    this.releaseUpstream()
    this.clearReopenTimer()
    this.reopenDelay = REOPEN_DELAY_MS
    this.resyncs = 0
    this.storm = false
    if (this.fanout.size > 0) {
      this.openUpstream()
    }
  }

  waitForSeq(seq: number, timeoutMs: number): Promise<void> {
    if (this.cache.hadLiveSnapshot && this.cache.seq !== undefined && this.cache.seq >= seq) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const waiter: SeqWaiter = {
        seq,
        resolve,
        timer: setTimeout(() => {
          const idx = this.seqWaiters.indexOf(waiter)
          if (idx !== -1) {
            this.seqWaiters.splice(idx, 1)
          }
          resolve()
        }, timeoutMs)
      }
      waiter.timer.unref?.()
      this.seqWaiters.push(waiter)
    })
  }

  teardown(): void {
    this.releaseUpstream()
    this.clearReopenTimer()
    this.cache.markClosed()
    this.flushSeqWaiters(true)
    this.fanout.closeAll()
  }

  private openUpstream(): void {
    const transport = this.deps.getTransport()
    if (!transport || !this.deps.isActive()) {
      return
    }
    const gen = ++this.upstreamGen
    const abort = new AbortController()
    this.upstreamAbort = abort
    if (!this.cache.hadLiveSnapshot) {
      this.cache.markConnecting()
    }
    void transport
      .subscribeLayout(
        this.environmentId,
        {
          onResponse: (response) => {
            if (this.upstreamGen !== gen) {
              return
            }
            if (!response.ok) {
              this.handleLoss(gen, response.error)
              return
            }
            this.handleFrame(gen, response.result)
          },
          onError: (error) => this.handleLoss(gen, error),
          onClose: () => this.handleLoss(gen)
        },
        abort.signal
      )
      .then(
        (sub) => {
          if (this.upstreamGen !== gen || abort.signal.aborted) {
            sub.close()
            return
          }
          this.upstream = sub
        },
        (error: unknown) => this.handleLoss(gen, error)
      )
  }

  private handleFrame(gen: number, value: unknown): void {
    const frame = readWorkspaceLayoutStreamFrame(value)
    if (!frame) {
      if (isKnownWorkspaceLayoutFrameType(value)) {
        this.resync(gen, 'unreadable layout frame')
      }
      return
    }
    if (frame.type === 'end') {
      this.handleLoss(gen)
      return
    }
    const applied = this.cache.applyFrame(frame)
    if (applied.kind === 'resync') {
      this.resync(gen, applied.reason)
      return
    }
    if (frame.type === 'snapshot') {
      if (!this.storm) {
        this.reopenDelay = REOPEN_DELAY_MS
      }
    } else if (frame.type === 'records') {
      this.resyncs = 0
      if (this.storm) {
        this.storm = false
        this.reopenDelay = REOPEN_DELAY_MS
      }
    }
    this.fanout.fanout(applied)
    this.flushSeqWaiters(applied.kind === 'reset')
    if (applied.kind !== 'records' || applied.workspaces.length > 0) {
      this.deps.onCommitted()
    }
  }

  private resync(gen: number, reason: string): void {
    if (this.upstreamGen !== gen) {
      return
    }
    if (!this.cache.hadLiveSnapshot || this.resyncs >= RESYNC_BUDGET) {
      this.storm ||= this.resyncs >= RESYNC_BUDGET
      this.handleLoss(gen, new Error(reason))
      return
    }
    this.resyncs += 1
    this.releaseUpstream()
    this.openUpstream()
  }

  private handleLoss(gen: number, error?: unknown): void {
    if (this.upstreamGen !== gen) {
      return
    }
    this.releaseUpstream()
    if (REFUSAL_CODES.some((code) => hasRuntimeRpcErrorCode(error, code))) {
      this.cache.markRefused()
      this.flushSeqWaiters(true)
      this.deps.onRefused()
      this.fanout.closeAll()
      return
    }
    // Transient disconnect: keep cached layouts read-only and never handBack to legacy mirror.
    this.cache.markReconnecting()
    this.flushSeqWaiters(true)
    if (!this.deps.isActive() || !this.deps.getTransport()) {
      return
    }
    const delay = this.reopenDelay
    this.reopenDelay = Math.min(this.reopenDelay * 2, REOPEN_DELAY_CAP_MS)
    this.clearReopenTimer()
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null
      this.openUpstream()
    }, delay)
    this.reopenTimer.unref?.()
  }

  private releaseUpstream(): void {
    this.upstreamGen += 1
    this.upstreamAbort?.abort()
    this.upstreamAbort = null
    this.upstream?.close()
    this.upstream = null
  }

  private clearReopenTimer(): void {
    if (this.reopenTimer) {
      clearTimeout(this.reopenTimer)
      this.reopenTimer = null
    }
  }

  private flushSeqWaiters(releaseAll: boolean): void {
    if (this.seqWaiters.length === 0) {
      return
    }
    const currentSeq = this.cache.seq
    const remaining: SeqWaiter[] = []
    for (const waiter of this.seqWaiters) {
      if (releaseAll || (currentSeq !== undefined && currentSeq >= waiter.seq)) {
        clearTimeout(waiter.timer)
        waiter.resolve()
      } else {
        remaining.push(waiter)
      }
    }
    this.seqWaiters.length = 0
    this.seqWaiters.push(...remaining)
  }
}
