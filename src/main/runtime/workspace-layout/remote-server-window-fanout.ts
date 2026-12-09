// Per-server multi-window fanout pool over RemoteServerLayoutCache.
// Reuses WindowGroupShareProjector + createWindowShareFrames so each window sees only its owned share
// with a gapless local seq plus sourceSeq for paired-server layout.apply settlement.

import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { WindowGroupShareProjector } from '../terminal/surface/window-layout-group-share'
import { createWindowShareFrames } from '../terminal/surface/window-layout-share-frames'
import type { RemoteCacheApplyResult, RemoteServerLayoutCache } from './remote-server-layout-cache'

const NONE: WorkspaceShare = { kind: 'none' }

const NOOP_DRAFTS = {
  attach: (_key: string, layout: PublishedWorkspaceLayout) => layout,
  forget: () => {},
  refilter: () => undefined,
  sync: () => {}
}

type WindowSubscription = {
  readonly subscriptionId: string
  readonly windowKey: string
  readonly shareOf: (key: string) => WorkspaceShare
  readonly drawn: Set<string>
  readonly groups: WindowGroupShareProjector
  readonly shareFrames: ReturnType<typeof createWindowShareFrames>
  localSeq: number
  sentSnapshot: boolean
  readonly emit: (frame: WorkspaceLayoutStreamFrame) => void
}

export class RemoteServerWindowFanout {
  private readonly subscriptions = new Set<WindowSubscription>()
  private readonly hostId: ReturnType<typeof toRuntimeExecutionHostId>

  constructor(
    private readonly cache: RemoteServerLayoutCache,
    private readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare,
    private readonly logFailure: (what: string, error: unknown) => void
  ) {
    this.hostId = toRuntimeExecutionHostId(cache.environmentId)
  }

  get size(): number {
    return this.subscriptions.size
  }

  subscribe(options: {
    readonly subscriptionId: string
    readonly windowKey: string
    readonly wanted?: (key: string) => boolean
    readonly emit: (frame: WorkspaceLayoutStreamFrame) => void
  }): { unsubscribe: () => void } {
    const wanted = options.wanted ?? (() => true)
    const shareOf = (key: string): WorkspaceShare =>
      wanted(key)
        ? this.shareForWindow(options.windowKey, workspaceIdentityOf(this.hostId, key))
        : NONE
    const drawn = new Set<string>()
    const groups = new WindowGroupShareProjector()
    const shareFrames = createWindowShareFrames({
      shareOf,
      drawn,
      groups,
      drafts: NOOP_DRAFTS,
      getShownLayout: (key) => this.cache.get(key)
    })
    const sub: WindowSubscription = {
      subscriptionId: options.subscriptionId,
      windowKey: options.windowKey,
      shareOf,
      drawn,
      groups,
      shareFrames,
      localSeq: 0,
      sentSnapshot: false,
      emit: options.emit
    }
    this.subscriptions.add(sub)
    if (this.cache.hadLiveSnapshot) {
      this.sendSnapshot(sub)
    }
    return {
      unsubscribe: () => {
        this.subscriptions.delete(sub)
      }
    }
  }

  /** Deliver a cache transition from the single upstream stream to every subscribed desktop window. */
  fanout(result: Exclude<RemoteCacheApplyResult, { kind: 'resync' }>): void {
    if (this.subscriptions.size === 0) {
      return
    }
    if (result.kind === 'reset') {
      for (const sub of this.subscriptions) {
        this.sendSnapshot(sub)
      }
      return
    }
    for (const sub of this.subscriptions) {
      if (!sub.sentSnapshot) {
        this.sendSnapshot(sub)
        continue
      }
      try {
        if (result.kind === 'records') {
          const filtered: WorkspaceLayoutRecordChange[] = []
          for (const change of result.workspaces) {
            const projected = sub.shareFrames.project(change)
            if (projected) {
              filtered.push(projected)
            }
          }
          // Satellite windows owning zero workspaces on this server stay completely silent.
          if (filtered.length === 0 && sub.drawn.size === 0) {
            continue
          }
          sub.emit({
            type: 'records',
            epoch: result.epoch,
            seq: ++sub.localSeq,
            sourceSeq: result.seq,
            workspaces: filtered
          })
          continue
        }
        if (result.kind === 'workspace') {
          const share = sub.shareOf(result.key)
          if (share.kind !== 'none') {
            sub.emit({
              type: 'workspace',
              key: result.key,
              layout: sub.shareFrames.whole(result.key, share, result.layout),
              seq: ++sub.localSeq,
              ...(result.seq !== undefined ? { sourceSeq: result.seq } : {})
            })
          } else if (sub.shareFrames.drop(result.key)) {
            sub.emit({
              type: 'removed',
              key: result.key,
              seq: ++sub.localSeq,
              ...(result.seq !== undefined ? { sourceSeq: result.seq } : {})
            })
          }
          continue
        }
        if (sub.shareFrames.drop(result.key)) {
          sub.emit({
            type: 'removed',
            key: result.key,
            seq: ++sub.localSeq,
            ...(result.seq !== undefined ? { sourceSeq: result.seq } : {})
          })
        }
      } catch (error) {
        this.logFailure(`remote fanout (${this.cache.environmentId}:${sub.windowKey})`, error)
      }
    }
  }

  /** Synchronously publish desktop window-ownership transfers for workspaces on this server. */
  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void {
    if (!this.cache.hadLiveSnapshot || this.subscriptions.size === 0) {
      return
    }
    const keys: string[] = []
    const seen = new Set<string>()
    for (const identity of workspaces) {
      if (getExecutionHostIdFromWorktreeHostIdentity(identity) !== this.hostId) {
        continue
      }
      const key = getWorktreeIdFromHostIdentity(identity)
      if (!seen.has(key)) {
        seen.add(key)
        keys.push(key)
      }
    }
    if (keys.length === 0) {
      return
    }
    const epoch = this.cache.epoch
    const sourceSeq = this.cache.seq
    for (const sub of this.subscriptions) {
      if (!sub.sentSnapshot) {
        continue
      }
      try {
        if (!epoch) {
          for (const key of keys) {
            const share = sub.shareOf(key)
            const layout = this.cache.get(key)
            if (share.kind !== 'none' && layout) {
              sub.emit({
                type: 'workspace',
                key,
                layout: sub.shareFrames.whole(key, share, layout),
                seq: ++sub.localSeq,
                ...(sourceSeq !== undefined ? { sourceSeq } : {})
              })
            } else if (share.kind === 'none' && sub.shareFrames.drop(key)) {
              sub.emit({
                type: 'removed',
                key,
                seq: ++sub.localSeq,
                ...(sourceSeq !== undefined ? { sourceSeq } : {})
              })
            }
          }
          continue
        }
        const filtered: WorkspaceLayoutRecordChange[] = []
        for (const key of keys) {
          const share = sub.shareOf(key)
          const layout = this.cache.get(key)
          if (share.kind === 'none') {
            if (sub.shareFrames.drop(key)) {
              filtered.push({ key, change: 'removed' })
            }
          } else if (layout) {
            const change = sub.shareFrames.ownerChange(key, share, layout)
            if (change) {
              filtered.push(change)
            }
          }
        }
        if (filtered.length > 0) {
          sub.emit({
            type: 'records',
            epoch,
            seq: ++sub.localSeq,
            ...(sourceSeq !== undefined ? { sourceSeq } : {}),
            workspaces: filtered
          })
        }
      } catch (error) {
        this.logFailure(`remote owner change (${this.cache.environmentId}:${sub.windowKey})`, error)
      }
    }
  }

  /** End every downstream window subscription (capability loss, refusal, or server removal). */
  closeAll(): void {
    const subs = [...this.subscriptions]
    this.subscriptions.clear()
    for (const sub of subs) {
      try {
        sub.emit({ type: 'end' })
      } catch (error) {
        this.logFailure(`remote fanout close (${this.cache.environmentId}:${sub.windowKey})`, error)
      }
    }
  }

  private sendSnapshot(sub: WindowSubscription): void {
    sub.drawn.clear()
    for (const key of this.cache.keys()) {
      sub.groups.forget(key)
    }
    sub.localSeq = 0
    sub.sentSnapshot = true
    const workspaces = this.cache.snapshot().flatMap((entry) => {
      const share = sub.shareOf(entry.key)
      return share.kind === 'none'
        ? []
        : [{ key: entry.key, layout: sub.shareFrames.whole(entry.key, share, entry.layout) }]
    })
    try {
      sub.emit({
        type: 'snapshot',
        subscriptionId: sub.subscriptionId,
        workspaces,
        seq: sub.localSeq,
        ...(this.cache.seq !== undefined ? { sourceSeq: this.cache.seq } : {}),
        ...(this.cache.epoch !== undefined ? { epoch: this.cache.epoch } : {})
      })
    } catch (error) {
      this.logFailure(`remote snapshot (${this.cache.environmentId}:${sub.windowKey})`, error)
    }
  }
}
