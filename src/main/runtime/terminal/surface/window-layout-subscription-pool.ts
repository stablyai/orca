import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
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
import {
  createStreamBrowserHydrationReader,
  type StreamBrowserHydrationSource
} from './workspace-layout-stream-hydration'

export type { WorkspaceLayoutOwnerChangeEntry } from './window-layout-editor-drafts'

export type LayoutListener = (event: WorkspaceLayoutStreamEvent) => void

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
 * Per-window layout subscription pool (D7): filters snapshots and frames per owner window,
 * tracks drawn keys so ownership loss emits `removed`, and maintains a gapless local sequence.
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
    const drawn = new Set<string>()
    let localSeq = 0
    const drafts = createWindowDraftSync({
      windowKey: options.windowKey,
      epoch: this.deps.epoch,
      drawn,
      wanted,
      ownsWorkspaceKey: options.ownsWorkspaceKey,
      getShownLayout: this.deps.getShownLayout,
      getWorkspaceEditorDrafts: this.deps.getWorkspaceEditorDrafts,
      getWorkspaceBrowserHydration: createStreamBrowserHydrationReader(
        this.deps.browserHydrationSource,
        this.deps.homeHostId
      ),
      nextSeq: () => ++localSeq,
      onEvent: options.onEvent
    })

    const edgeListener: LayoutListener = (event) => {
      if (event.type !== 'records') {
        if (wanted(event.key) && options.ownsWorkspaceKey(event.key)) {
          if (event.type === 'removed') {
            if (drawn.delete(event.key)) {
              drafts.forget(event.key)
              options.onEvent({ ...event, seq: ++localSeq })
            }
          } else {
            drawn.add(event.key)
            options.onEvent({
              ...event,
              layout: drafts.attach(event.key, event.layout),
              seq: ++localSeq
            })
          }
        } else if (drawn.delete(event.key)) {
          drafts.forget(event.key)
          options.onEvent({ type: 'removed', key: event.key, seq: ++localSeq })
        }
        return
      }
      const filtered: WorkspaceLayoutRecordChange[] = []
      for (const change of event.workspaces) {
        if (wanted(change.key) && options.ownsWorkspaceKey(change.key)) {
          if (change.change === 'removed') {
            if (drawn.delete(change.key)) {
              drafts.forget(change.key)
              filtered.push(change)
            }
          } else if (change.change === 'layout') {
            drawn.add(change.key)
            filtered.push({
              key: change.key,
              change: 'layout',
              layout: drafts.attach(change.key, change.layout)
            })
          } else if (!drawn.has(change.key)) {
            const full = this.deps.getShownLayout(change.key)
            if (full) {
              drawn.add(change.key)
              filtered.push({
                key: change.key,
                change: 'layout',
                layout: drafts.attach(change.key, full)
              })
            }
          } else {
            drawn.add(change.key)
            filtered.push(change)
          }
        } else if (drawn.delete(change.key)) {
          drafts.forget(change.key)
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
    const filteredSnapshot = base.snapshot.flatMap((entry) => {
      if (!wanted(entry.key) || !options.ownsWorkspaceKey(entry.key)) {
        return []
      }
      drawn.add(entry.key)
      return [{ key: entry.key, layout: drafts.attach(entry.key, entry.layout) }]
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
                options.onEvent({
                  type: 'workspace',
                  key,
                  layout: drafts.attach(key, layout),
                  seq: ++localSeq
                })
              }
            } else if (drawn.delete(key)) {
              drafts.forget(key)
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
              filtered.push({ key, change: 'layout', layout: drafts.attach(key, layout) })
            }
          } else if (drawn.delete(key)) {
            drafts.forget(key)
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
    nextGlobalSeq: () => number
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
