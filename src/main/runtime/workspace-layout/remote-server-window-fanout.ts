// Per-server multi-window fanout pool over RemoteServerLayoutCache.
// Reuses WindowGroupShareProjector + createWindowShareFrames so each window sees only its owned share
// with a gapless local seq plus sourceSeq for paired-server layout.apply settlement.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlay } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceLayoutRecordChange } from '#shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamFrame } from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { WindowGroupShareProjector } from '../terminal/surface/window-layout-group-share'
import { createWindowShareFrames } from '../terminal/surface/window-layout-share-frames'
import type { RemoteCacheApplyResult, RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  createRemoteOverlayDrafts,
  projectRemoteOwnerChange,
  projectRemoteRecordChanges
} from './remote-server-overlay-drafts'

const NONE: WorkspaceShare = { kind: 'none' }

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
  readonly onRefused?: (code: string) => void
}

export class RemoteServerWindowFanout {
  private readonly subscriptions = new Set<WindowSubscription>()
  private readonly heldWorkspaces = new Map<string, number>()
  private readonly heldDirty = new Set<string>()
  private readonly hostId: ReturnType<typeof toRuntimeExecutionHostId>

  constructor(
    private readonly cache: RemoteServerLayoutCache,
    private readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare,
    private readonly logFailure: (what: string, error: unknown) => void,
    private readonly readOverlay?: () => PureClientDesktopOverlay | null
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
    readonly onRefused?: (code: string) => void
    readonly deferInitialSnapshot?: boolean
  }): { unsubscribe: () => void; sendCachedSnapshot: () => void } {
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
      drafts: createRemoteOverlayDrafts(this.readOverlay, this.cache.environmentId),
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
      emit: options.emit,
      onRefused: options.onRefused
    }
    this.subscriptions.add(sub)
    const sendCachedSnapshot = (): void => {
      if (this.subscriptions.has(sub) && !sub.sentSnapshot && this.cache.hadLiveSnapshot) {
        this.sendSnapshot(sub)
      }
    }
    if (!options.deferInitialSnapshot) {
      sendCachedSnapshot()
    }
    return { unsubscribe: () => void this.subscriptions.delete(sub), sendCachedSnapshot }
  }

  /** Hold fanout for `workspaceKey` while an ownership commit is in flight so windows never see pre-commit shares. */
  holdWorkspace(workspaceKey: string): (flushIfDirty: boolean) => void {
    this.heldWorkspaces.set(workspaceKey, (this.heldWorkspaces.get(workspaceKey) ?? 0) + 1)
    let released = false
    return (flushIfDirty: boolean) => {
      if (released) {
        return
      }
      released = true
      const next = (this.heldWorkspaces.get(workspaceKey) ?? 1) - 1
      if (next > 0) {
        this.heldWorkspaces.set(workspaceKey, next)
        return
      }
      this.heldWorkspaces.delete(workspaceKey)
      const wasDirty = this.heldDirty.delete(workspaceKey)
      if (flushIfDirty && wasDirty) {
        this.publishOwnerChange([workspaceIdentityOf(this.hostId, workspaceKey)])
      }
    }
  }

  /** Deliver a cache transition from the single upstream stream to every subscribed desktop window. */
  fanout(result: Exclude<RemoteCacheApplyResult, { kind: 'resync' }>): void {
    if (this.subscriptions.size === 0) {
      return
    }
    if (result.kind === 'reset') {
      this.heldDirty.clear()
      for (const sub of this.subscriptions) {
        this.sendSnapshot(sub)
      }
      return
    }
    if (result.kind === 'records') {
      let heldAny = false
      const unheld: WorkspaceLayoutRecordChange[] = []
      for (const change of result.workspaces) {
        if (this.heldWorkspaces.has(change.key)) {
          this.heldDirty.add(change.key)
          heldAny = true
        } else {
          unheld.push(change)
        }
      }
      if (heldAny && unheld.length === 0) {
        return
      }
      for (const sub of this.subscriptions) {
        if (!sub.sentSnapshot) {
          this.sendSnapshot(sub)
          continue
        }
        try {
          const filtered = projectRemoteRecordChanges(
            sub.shareFrames,
            sub.shareOf,
            (key) => this.cache.get(key),
            unheld,
            this.readOverlay
          )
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
        } catch (error) {
          this.logFailure(`remote fanout (${this.cache.environmentId}:${sub.windowKey})`, error)
        }
      }
      return
    }
    if (this.heldWorkspaces.has(result.key)) {
      this.heldDirty.add(result.key)
      return
    }
    for (const sub of this.subscriptions) {
      if (!sub.sentSnapshot) {
        this.sendSnapshot(sub)
        continue
      }
      try {
        this.emitSingleWorkspace(
          sub,
          result.key,
          result.kind === 'workspace' ? result.layout : undefined,
          result.seq
        )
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
    const keys = [
      ...new Set(
        workspaces
          .filter((ws) => getExecutionHostIdFromWorktreeHostIdentity(ws) === this.hostId)
          .map(getWorktreeIdFromHostIdentity)
      )
    ]
    if (keys.length === 0) {
      return
    }
    const { epoch, seq: sourceSeq } = this.cache
    for (const sub of this.subscriptions) {
      if (!sub.sentSnapshot) {
        continue
      }
      try {
        if (!epoch) {
          for (const key of keys) {
            this.emitSingleWorkspace(sub, key, this.cache.get(key), sourceSeq)
          }
          continue
        }
        const filtered = keys.flatMap((key) => {
          const share = sub.shareOf(key)
          return projectRemoteOwnerChange(
            sub.shareFrames,
            key,
            share,
            this.cache.get(key),
            this.readOverlay
          )
        })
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
  closeAll(refusedCode?: string): void {
    const subs = [...this.subscriptions]
    this.subscriptions.clear()
    this.heldDirty.clear()
    for (const sub of subs) {
      try {
        if (refusedCode !== undefined && sub.onRefused) {
          sub.onRefused(refusedCode)
        } else {
          sub.emit({ type: 'end' })
        }
      } catch (error) {
        this.logFailure(`remote fanout close (${this.cache.environmentId}:${sub.windowKey})`, error)
      }
    }
  }

  private emitSingleWorkspace(
    sub: WindowSubscription,
    key: string,
    layout: PublishedWorkspaceLayout | undefined,
    sourceSeq: number | undefined
  ): void {
    const share = sub.shareOf(key)
    const seqField = sourceSeq !== undefined ? { sourceSeq } : {}
    if (share.kind !== 'none' && layout) {
      const whole = sub.shareFrames.whole(key, share, layout)
      sub.emit({ type: 'workspace', key, layout: whole, seq: ++sub.localSeq, ...seqField })
    } else if (sub.shareFrames.drop(key)) {
      sub.emit({
        type: 'removed',
        key,
        ...(layout ? { reason: 'window-transfer' } : {}),
        seq: ++sub.localSeq,
        ...seqField
      })
    }
  }

  private sendSnapshot(sub: WindowSubscription): void {
    sub.drawn.forEach((key) => sub.shareFrames.drop(key))
    sub.drawn.clear()
    sub.localSeq = 0
    sub.sentSnapshot = true
    const workspaces = this.cache.snapshot().flatMap((entry) => {
      if (this.heldWorkspaces.has(entry.key)) {
        // Defer held transfers until commit releases the hold so resubscribes never see pre-commit shares.
        this.heldDirty.add(entry.key)
        return []
      }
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
        ...(this.cache.epoch !== undefined ? { epoch: this.cache.epoch } : {}),
        ...(this.cache.runtimeId ? { sourceRuntimeId: this.cache.runtimeId } : {})
      })
    } catch (error) {
      this.logFailure(`remote snapshot (${this.cache.environmentId}:${sub.windowKey})`, error)
    }
  }
}
