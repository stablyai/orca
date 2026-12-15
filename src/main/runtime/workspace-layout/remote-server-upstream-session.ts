// Single paired-server upstream layout.subscribe session: owns cache, window fanout, resync/backoff, and seq waiters.

import { hasRuntimeRpcErrorCode } from '../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import {
  isKnownWorkspaceLayoutFrameType,
  readWorkspaceLayoutStreamFrame
} from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  capturePrevPaneHandles,
  capturePrevPaneRoots,
  extractRemoteStructuralDelta,
  type RemoteLayoutStructuralDelta,
  type RemoteServerLayoutTransport
} from './remote-server-layout-types'
import { RemoteServerWindowFanout } from './remote-server-window-fanout'

export type { RemoteLayoutStructuralDelta }

const REOPEN_DELAY_MS = 1_000
const REOPEN_DELAY_CAP_MS = 30_000
const RESYNC_BUDGET = 3
const REFUSAL_CODES = ['method_not_found', 'forbidden'] as const

type SeqWaiter = {
  readonly seq: number
  readonly expectedEpoch: string | undefined
  readonly resolve: (reached: boolean) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export class RemoteServerUpstreamSession {
  readonly cache: RemoteServerLayoutCache
  readonly fanout: RemoteServerWindowFanout
  pairingRevision: number
  statusIdentity: string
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
    statusIdentity: string,
    private readonly deps: {
      readonly getTransport: () => RemoteServerLayoutTransport | null
      readonly isActive: () => boolean
      readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare
      readonly logFailure: (what: string, error: unknown) => void
      readonly onRefused: (code: string) => void
      readonly onCommitted: (delta: RemoteLayoutStructuralDelta) => void
    }
  ) {
    this.pairingRevision = pairingRevision
    this.statusIdentity = statusIdentity
    this.cache = new RemoteServerLayoutCache(environmentId)
    this.fanout = new RemoteServerWindowFanout(this.cache, deps.shareForWindow, deps.logFailure)
  }

  ensureUpstream(): void {
    if (this.upstream || this.upstreamAbort || this.reopenTimer) {
      return
    }
    this.openUpstream()
  }

  /** Resync a live or connecting upstream stream (or reopen immediately if backed off) to recover stalls. */
  refreshUpstream(reason = 'downstream resync requested'): boolean {
    if (!this.deps.isActive() || !this.deps.getTransport()) {
      return false
    }
    if (this.upstream || this.upstreamAbort) {
      this.resync(this.upstreamGen, reason)
      return true
    }
    this.clearReopenTimer()
    this.openUpstream()
    return true
  }

  reconnectNowIfIdle(): void {
    if (!this.upstream && !this.upstreamAbort && this.deps.isActive()) {
      this.clearReopenTimer()
      this.openUpstream()
    }
  }

  restart(pairingRevision: number, statusIdentity: string): void {
    this.pairingRevision = pairingRevision
    this.statusIdentity = statusIdentity
    this.releaseUpstream()
    this.clearReopenTimer()
    this.reopenDelay = REOPEN_DELAY_MS
    this.resyncs = 0
    this.storm = false
    this.failSeqWaiters()
    if (this.deps.isActive()) {
      this.openUpstream()
    }
  }

  /** Wait until `cache.seq >= seq` on the current live epoch; resolves false on timeout, loss, or epoch reset. */
  waitForSeq(seq: number, timeoutMs: number): Promise<boolean> {
    if (
      this.cache.status === 'live' &&
      this.cache.hadLiveSnapshot &&
      this.cache.seq !== undefined &&
      this.cache.seq >= seq
    ) {
      return Promise.resolve(true)
    }
    if (this.cache.status === 'refused' || this.cache.status === 'closed') {
      return Promise.resolve(false)
    }
    const expectedEpoch = this.cache.epoch
    return new Promise((resolve) => {
      const waiter: SeqWaiter = {
        seq,
        expectedEpoch,
        resolve,
        timer: setTimeout(() => {
          const idx = this.seqWaiters.indexOf(waiter)
          if (idx !== -1) {
            this.seqWaiters.splice(idx, 1)
          }
          resolve(false)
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
    this.failSeqWaiters()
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
    const prevPaneRoots =
      frame.type === 'records' ? capturePrevPaneRoots(this.cache, frame.workspaces) : undefined
    const prevPaneHandles =
      frame.type === 'records' ? capturePrevPaneHandles(this.cache, frame.workspaces) : undefined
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
    this.settleSeqWaiters(applied.kind === 'reset')
    const structuralDelta = extractRemoteStructuralDelta(applied, prevPaneRoots, prevPaneHandles)
    if (structuralDelta) {
      this.deps.onCommitted(structuralDelta)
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
    const refusedCode = REFUSAL_CODES.find((code) => hasRuntimeRpcErrorCode(error, code))
    if (refusedCode !== undefined) {
      this.cache.markRefused()
      this.failSeqWaiters()
      this.deps.onRefused(refusedCode)
      this.fanout.closeAll(refusedCode)
      return
    }
    // Transient disconnect: keep cached layouts read-only and never handBack to legacy mirror.
    this.cache.markReconnecting()
    this.failSeqWaiters()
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

  private failSeqWaiters(): void {
    if (this.seqWaiters.length === 0) {
      return
    }
    const pending = this.seqWaiters.splice(0)
    for (const waiter of pending) {
      clearTimeout(waiter.timer)
      waiter.resolve(false)
    }
  }

  private settleSeqWaiters(reset: boolean): void {
    if (this.seqWaiters.length === 0) {
      return
    }
    const currentSeq = this.cache.seq
    const currentEpoch = this.cache.epoch
    const remaining: SeqWaiter[] = []
    for (const waiter of this.seqWaiters) {
      const sameEpoch = waiter.expectedEpoch === undefined || waiter.expectedEpoch === currentEpoch
      if (sameEpoch && currentSeq !== undefined && currentSeq >= waiter.seq) {
        clearTimeout(waiter.timer)
        waiter.resolve(true)
      } else if (reset || !sameEpoch) {
        clearTimeout(waiter.timer)
        waiter.resolve(false)
      } else {
        remaining.push(waiter)
      }
    }
    this.seqWaiters.length = 0
    this.seqWaiters.push(...remaining)
  }
}
