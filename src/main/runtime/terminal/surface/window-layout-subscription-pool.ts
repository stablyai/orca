import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  type WorkspaceLayoutRecordChange
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { shownRecordsOf } from './shown-workspace-layouts'

type ShownLayoutEntry = Parameters<typeof shownRecordsOf>[0]

export function buildRecordsWorkspaceChanges(
  removed: readonly string[],
  changed: ReadonlyMap<string, { previous?: ShownLayoutEntry; current: ShownLayoutEntry }>
): WorkspaceLayoutRecordChange[] {
  const workspaces: WorkspaceLayoutRecordChange[] = removed.map((key) => ({
    key,
    change: 'removed'
  }))
  for (const [key, { previous, current }] of changed) {
    const change = previous
      ? diffPublishedLayouts(key, shownRecordsOf(previous), shownRecordsOf(current), current.layout)
      : { key, change: 'layout' as const, layout: current.layout }
    if (change) {
      workspaces.push(change)
    }
  }
  return workspaces
}

export type LayoutListener = (event: WorkspaceLayoutStreamEvent) => void

export type WorkspaceLayoutOwnerChangeEntry = {
  readonly key: string
  readonly layout: PublishedWorkspaceLayout | null
}

export type WindowLayoutSubscriptionOptions = {
  readonly windowKey: string
  readonly ownsWorkspaceKey: (key: string) => boolean
  readonly wanted?: (key: string) => boolean
  readonly onEvent: LayoutListener
}

type WindowSubscriptionRecord = {
  readonly id: number
  readonly windowKey: string
  readonly readSeq: () => number
  readonly onOwnerChange: (entries: readonly WorkspaceLayoutOwnerChangeEntry[]) => void
}

type BaseSubscription = {
  readonly snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
  readonly seq: number
  readonly epoch?: string
  readonly unsubscribe: () => void
}

/**
 * Per-window layout subscription pool (D7): filters snapshots and frames per owner window,
 * tracks drawn keys so ownership loss emits `removed`, and maintains a gapless local sequence.
 */
export class WindowLayoutSubscriptionPool {
  private readonly edgeListeners = new Set<LayoutListener>()
  private readonly subscriptions = new Set<WindowSubscriptionRecord>()
  private readonly latestByWindowKey = new Map<string, WindowSubscriptionRecord>()
  private nextId = 0

  constructor(
    private readonly deps: {
      readonly epoch: string | undefined
      readonly getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
      readonly homeHostId: (key: string) => ExecutionHostId | null
      readonly logFailure: (what: string, error: unknown) => void
    }
  ) {}

  isWindowEdgeListener(listener: LayoutListener): boolean {
    return this.edgeListeners.has(listener)
  }

  get size(): number {
    return this.subscriptions.size
  }

  readSeqForWindow(windowKey: string): number | undefined {
    return this.latestByWindowKey.get(windowKey)?.readSeq()
  }

  subscribe(
    options: WindowLayoutSubscriptionOptions,
    subscribeBase: (listener: LayoutListener) => BaseSubscription
  ): {
    snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
    seq: number
    epoch?: string
    unsubscribe: () => void
  } {
    const wanted = options.wanted ?? (() => true)
    const drawn = new Set<string>()
    let localSeq = 0

    const edgeListener: LayoutListener = (event) => {
      if (event.type !== 'records') {
        if (wanted(event.key) && options.ownsWorkspaceKey(event.key)) {
          if (event.type === 'removed') {
            if (drawn.delete(event.key)) {
              options.onEvent({ ...event, seq: ++localSeq })
            }
          } else {
            drawn.add(event.key)
            options.onEvent({ ...event, seq: ++localSeq })
          }
        } else if (drawn.delete(event.key)) {
          options.onEvent({ type: 'removed', key: event.key, seq: ++localSeq })
        }
        return
      }
      const filtered: WorkspaceLayoutRecordChange[] = []
      for (const change of event.workspaces) {
        if (wanted(change.key) && options.ownsWorkspaceKey(change.key)) {
          if (change.change === 'removed') {
            if (drawn.delete(change.key)) {
              filtered.push(change)
            }
          } else if (!drawn.has(change.key) && change.change !== 'layout') {
            const full = this.deps.getShownLayout(change.key)
            if (full) {
              drawn.add(change.key)
              filtered.push({ key: change.key, change: 'layout', layout: full })
            }
          } else {
            drawn.add(change.key)
            filtered.push(change)
          }
        } else if (drawn.delete(change.key)) {
          filtered.push({ key: change.key, change: 'removed' })
        }
      }
      if (filtered.length === 0) {
        return
      }
      options.onEvent({
        type: 'records',
        epoch: event.epoch,
        seq: ++localSeq,
        workspaces: filtered
      })
    }

    const base = subscribeBase(edgeListener)
    this.edgeListeners.add(edgeListener)
    const filteredSnapshot = base.snapshot.filter((entry) => {
      const keep = wanted(entry.key) && options.ownsWorkspaceKey(entry.key)
      if (keep) {
        drawn.add(entry.key)
      }
      return keep
    })

    const record: WindowSubscriptionRecord = {
      id: ++this.nextId,
      windowKey: options.windowKey,
      readSeq: () => localSeq,
      onOwnerChange: (entries) => {
        if (!ORCA_LAYOUT_OWNER_IS_MAIN || !this.deps.epoch) {
          for (const { key, layout } of entries) {
            if (wanted(key) && options.ownsWorkspaceKey(key)) {
              if (layout) {
                drawn.add(key)
                options.onEvent({ type: 'workspace', key, layout, seq: ++localSeq })
              }
            } else if (drawn.delete(key)) {
              options.onEvent({ type: 'removed', key, seq: ++localSeq })
            }
          }
          return
        }
        const filtered: WorkspaceLayoutRecordChange[] = []
        for (const { key, layout } of entries) {
          if (wanted(key) && options.ownsWorkspaceKey(key)) {
            if (layout) {
              drawn.add(key)
              filtered.push({ key, change: 'layout', layout })
            }
          } else if (drawn.delete(key)) {
            filtered.push({ key, change: 'removed' })
          }
        }
        if (filtered.length === 0) {
          return
        }
        options.onEvent({
          type: 'records',
          epoch: this.deps.epoch,
          seq: ++localSeq,
          workspaces: filtered
        })
      }
    }
    this.subscriptions.add(record)
    this.latestByWindowKey.set(options.windowKey, record)

    return {
      snapshot: filteredSnapshot,
      seq: localSeq,
      ...(base.epoch ? { epoch: base.epoch } : {}),
      unsubscribe: () => {
        this.edgeListeners.delete(edgeListener)
        this.subscriptions.delete(record)
        if (this.latestByWindowKey.get(options.windowKey)?.id === record.id) {
          this.latestByWindowKey.delete(options.windowKey)
        }
        base.unsubscribe()
      }
    }
  }

  publishOwnerChange(
    workspaces: readonly WorkspaceIdentity[],
    allListeners: ReadonlySet<LayoutListener>,
    nextGlobalSeq: () => number
  ): void {
    const entries: WorkspaceLayoutOwnerChangeEntry[] = []
    const seenKeys = new Set<string>()
    for (const identity of workspaces) {
      const hasSeparator = identity.includes('|')
      const key = hasSeparator ? getWorktreeIdFromHostIdentity(identity) : identity
      const hostId = hasSeparator ? getExecutionHostIdFromWorktreeHostIdentity(identity) : undefined
      if (seenKeys.has(key)) {
        continue
      }
      if (hostId !== undefined) {
        let home: ExecutionHostId | null = null
        try {
          home = this.deps.homeHostId(key)
        } catch {
          home = null
        }
        if (home !== null && home !== hostId) {
          continue
        }
      }
      seenKeys.add(key)
      entries.push({ key, layout: this.deps.getShownLayout(key) ?? null })
    }
    if (entries.length === 0) {
      return
    }
    for (const sub of this.subscriptions) {
      try {
        sub.onOwnerChange(entries)
      } catch (error) {
        this.deps.logFailure('window owner-change listener', error)
      }
    }
    // Non-window subscribers (paired desktops) receive an empty frame so their global sequence stays gapless.
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      this.deps.epoch &&
      allListeners.size > this.subscriptions.size
    ) {
      const emptyFrame: WorkspaceLayoutStreamEvent = {
        type: 'records',
        epoch: this.deps.epoch,
        seq: nextGlobalSeq(),
        workspaces: []
      }
      for (const listener of allListeners) {
        if (!this.edgeListeners.has(listener)) {
          try {
            listener(emptyFrame)
          } catch (error) {
            this.deps.logFailure('listener', error)
          }
        }
      }
    }
  }
}
