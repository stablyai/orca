import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../shared/window-ownership/window-group-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { EditorDraft } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  createWindowDraftSync,
  currentDraftWriteWindowKey,
  DraftWriteWindowTracker,
  resolveOwnerChangeEntries,
  type WorkspaceLayoutOwnerChangeEntry
} from './window-layout-editor-drafts'
import { WindowGroupShareProjector } from './window-layout-group-share'
import { createWindowShareFrames } from './window-layout-share-frames'
import {
  createStreamBrowserHydrationReader,
  type StreamBrowserHydrationSource
} from './workspace-layout-stream-hydration'

export type { WorkspaceLayoutOwnerChangeEntry } from './window-layout-editor-drafts'

const NONE: WorkspaceShare = { kind: 'none' }

export type LayoutListener = (event: WorkspaceLayoutStreamEvent) => void

export type WindowLayoutSubscriptionOptions = {
  readonly windowKey: string
  /** What this window draws of a workspace; read on every frame, so it must be cheap. */
  readonly shareOf: (key: string) => WorkspaceShare
  readonly wanted?: (key: string) => boolean
  readonly onEvent: LayoutListener
}

type WindowSubscriptionRecord = {
  readonly id: number
  readonly windowKey: string
  readonly readSeq: () => number
  readonly onOwnerChange: (entries: readonly WorkspaceLayoutOwnerChangeEntry[]) => void
  readonly syncEditorDrafts: (
    keys: ReadonlySet<string> | 'all',
    writerOf: (key: string) => string | null
  ) => void
}

type BaseSubscription = {
  readonly snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
  readonly seq: number
  readonly epoch?: string
  readonly unsubscribe: () => void
}

/**
 * Per-window layout subscription pool (D7): filters snapshots and frames to what each window draws
 * (a whole workspace, or some of its groups), tracks drawn keys so ownership loss emits `removed`,
 * and maintains a gapless local sequence.
 */
export class WindowLayoutSubscriptionPool {
  private readonly edgeListeners = new Set<LayoutListener>()
  private readonly subscriptions = new Set<WindowSubscriptionRecord>()
  private readonly latestByWindowKey = new Map<string, WindowSubscriptionRecord>()
  private readonly draftWrites = new DraftWriteWindowTracker()
  private nextId = 0

  constructor(
    private readonly deps: {
      readonly epoch: string | undefined
      readonly getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
      readonly getWorkspaceEditorDrafts?: (key: string) => Record<string, EditorDraft> | undefined
      readonly browserHydrationSource?: StreamBrowserHydrationSource
      readonly homeHostId: (key: string) => WorkspaceSessionPartitionId | null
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
    const shareOf = (key: string): WorkspaceShare => (wanted(key) ? options.shareOf(key) : NONE)
    const drawn = new Set<string>()
    const groups = new WindowGroupShareProjector()
    let localSeq = 0
    const drafts = createWindowDraftSync({
      windowKey: options.windowKey,
      epoch: this.deps.epoch,
      drawn,
      wanted,
      shows: (key) => shareOf(key).kind !== 'none',
      getShownLayout: this.deps.getShownLayout,
      getWorkspaceEditorDrafts: this.deps.getWorkspaceEditorDrafts,
      getWorkspaceBrowserHydration: createStreamBrowserHydrationReader(
        this.deps.browserHydrationSource,
        this.deps.homeHostId
      ),
      // Filtered by the share now, which may have moved since the window's last frame.
      visible: {
        drafts: (key, all) => {
          const share = shareOf(key)
          return share.kind === 'groups'
            ? groups.drafts(key, all, share.groupIds, this.deps.getShownLayout(key))
            : share.kind === 'all'
              ? all
              : undefined
        },
        browserHydration: (key, all) => {
          const share = shareOf(key)
          return share.kind === 'groups'
            ? groups.browserHydration(key, all, share.groupIds, this.deps.getShownLayout(key))
            : share.kind === 'all'
              ? all
              : undefined
        }
      },
      nextSeq: () => ++localSeq,
      onEvent: options.onEvent
    })

    const { whole, drop, project, ownerChange } = createWindowShareFrames({
      shareOf,
      drawn,
      groups,
      drafts,
      getShownLayout: this.deps.getShownLayout
    })

    const edgeListener: LayoutListener = (event) => {
      if (event.type !== 'records') {
        const share = shareOf(event.key)
        if (event.type === 'workspace' && share.kind !== 'none') {
          options.onEvent({
            ...event,
            layout: whole(event.key, share, event.layout),
            seq: ++localSeq
          })
        } else if (drop(event.key)) {
          options.onEvent({ type: 'removed', key: event.key, seq: ++localSeq })
        }
        return
      }
      const filtered: WorkspaceLayoutRecordChange[] = []
      for (const change of event.workspaces) {
        const projected = project(change)
        if (projected) {
          filtered.push(projected)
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
    const filteredSnapshot = base.snapshot.flatMap((entry) => {
      const share = shareOf(entry.key)
      return share.kind === 'none'
        ? []
        : [{ key: entry.key, layout: whole(entry.key, share, entry.layout) }]
    })

    const record: WindowSubscriptionRecord = {
      id: ++this.nextId,
      windowKey: options.windowKey,
      readSeq: () => localSeq,
      onOwnerChange: (entries) => {
        if (!ORCA_LAYOUT_OWNER_IS_MAIN || !this.deps.epoch) {
          for (const { key, layout } of entries) {
            const share = shareOf(key)
            if (share.kind !== 'none') {
              if (layout) {
                options.onEvent({
                  type: 'workspace',
                  key,
                  layout: whole(key, share, layout),
                  seq: ++localSeq
                })
              }
            } else if (drop(key)) {
              options.onEvent({ type: 'removed', key, seq: ++localSeq })
            }
          }
          return
        }
        const filtered: WorkspaceLayoutRecordChange[] = []
        for (const { key, layout } of entries) {
          const share = shareOf(key)
          if (share.kind === 'none') {
            if (drop(key)) {
              filtered.push({ key, change: 'removed' })
            }
          } else if (layout) {
            const change = ownerChange(key, share, layout)
            if (change) {
              filtered.push(change)
            }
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
      },
      syncEditorDrafts: drafts.sync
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

  noteDraftWrite(workspaces: ReadonlySet<string> | undefined): void {
    // Self-echo suppression relies on invalidate running synchronously inside runWithDraftWriteWindow.
    if (this.subscriptions.size > 0) {
      this.draftWrites.noteWrite(workspaces, currentDraftWriteWindowKey())
    }
  }

  clearPendingDraftWrites(): void {
    this.draftWrites.clear()
  }

  flushPendingEditorDrafts(): void {
    const { keys, writerOf } = this.draftWrites.take()
    if (!keys || this.subscriptions.size === 0) {
      return
    }
    for (const sub of this.subscriptions) {
      try {
        sub.syncEditorDrafts(keys, writerOf)
      } catch (error) {
        this.deps.logFailure('window editor-draft listener', error)
      }
    }
  }

  publishOwnerChange(
    workspaces: readonly WorkspaceIdentity[],
    allListeners: ReadonlySet<LayoutListener>,
    nextGlobalSeq: () => number,
    extraListeners?: ReadonlySet<LayoutListener>
  ): void {
    const entries = resolveOwnerChangeEntries(workspaces, this.deps)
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
    const hasNonWindowListeners =
      allListeners.size > this.subscriptions.size || (extraListeners?.size ?? 0) > 0
    if (ORCA_LAYOUT_OWNER_IS_MAIN && this.deps.epoch && hasNonWindowListeners) {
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
      for (const listener of extraListeners ?? []) {
        try {
          listener(emptyFrame)
        } catch (error) {
          this.deps.logFailure('remote listener', error)
        }
      }
    }
  }
}
