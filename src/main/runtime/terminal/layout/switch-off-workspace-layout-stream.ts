// Lazy-free read-only workspace layout stream used when ORCA_LAYOUT_OWNER=window and the switch-on bundle is not loaded.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { stableJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  WorkspaceLayoutEvent,
  WorkspaceLayoutStreamEvent
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { withLiveTitles } from '../surface/published-pane-live-titles'
import type {
  LayoutOperationCommit,
  WorkspaceLayoutReads
} from '../surface/workspace-layout-stream'

type LayoutListener = (event: WorkspaceLayoutStreamEvent) => void

type SwitchOffStreamStore = Pick<
  RuntimeStore,
  'getWorkspaceSession' | 'getWorkspaceSessionHostIds' | 'onWorkspaceSessionWritten'
>

type SwitchOffStreamDeps = {
  store: () => SwitchOffStreamStore | null
  homeHostId: (key: string) => ExecutionHostId | null
  liveTitle: (ptyId: string) => string | null
}

type ShownEntry = {
  json: string
  liveTitles: string
  layout: PublishedWorkspaceLayout
}

export type WorkspaceLayoutStreamLike = WorkspaceLayoutReads & {
  subscribe(listener: LayoutListener): {
    snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
    seq: number
    epoch?: string
    unsubscribe: () => void
  }
  markLiveTitlesDirty(ref: string): void
  replyAfterCommit<T extends object>(request: () => Promise<T>): Promise<T & { frameSeq: number }>
}

function addDirty(
  dirty: Set<ExecutionHostId> | 'all' | null,
  hostId: ExecutionHostId | null
): Set<ExecutionHostId> | 'all' {
  if (hostId === null || dirty === 'all') {
    return 'all'
  }
  return new Set([...(dirty ?? []), hostId])
}

/** Serves switch-off layout.subscribe, workspaceLayoutReads and replyAfterCommit without loading switch-on modules. */
export class SwitchOffWorkspaceLayoutStream implements WorkspaceLayoutStreamLike {
  private readonly listeners = new Set<LayoutListener>()
  private readonly commitListeners = new Set<(commit: LayoutOperationCommit) => void>()
  private readonly shown = new Map<string, ShownEntry>()
  private stopWatching: (() => void) | null = null
  private projecting = false
  private dirty = false
  private liveDirty = false
  private touched: Set<ExecutionHostId> | 'all' | null = null
  private flushQueued = false
  private seq = 0

  constructor(private readonly deps: SwitchOffStreamDeps) {}

  subscribe(listener: LayoutListener) {
    if (!this.projecting) {
      this.projecting = true
      this.shown.clear()
      this.dirty = true
    }
    this.flush()
    this.listeners.add(listener)
    this.watch()
    const snapshot = [...this.shown].map(([key, { layout }]) => ({ key, layout }))
    return {
      snapshot,
      seq: this.seq,
      unsubscribe: () => {
        if (!this.listeners.delete(listener) || this.listeners.size > 0) {
          return
        }
        this.projecting = false
        this.dirty = false
        this.liveDirty = false
        this.shown.clear()
        this.watch()
      }
    }
  }

  onLayoutOperationCommitted(listener: (commit: LayoutOperationCommit) => void): () => void {
    this.commitListeners.add(listener)
    this.watch()
    return () => {
      this.commitListeners.delete(listener)
      this.watch()
    }
  }

  readPartition(hostId: ExecutionHostId): LoadedWorkspaceLayoutRead | null {
    const session = this.deps.store()?.getWorkspaceSession?.(hostId) ?? null
    return session
      ? loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
      : null
  }

  markLiveTitlesDirty(_ref: string): void {
    if (!this.projecting) {
      return
    }
    this.liveDirty = true
    this.schedule()
  }

  async replyAfterCommit<T extends object>(
    request: () => Promise<T>
  ): Promise<T & { frameSeq: number }> {
    const result = await request()
    this.flush()
    return { ...result, frameSeq: this.seq }
  }

  private watch(): void {
    const wanted = this.listeners.size > 0 || this.commitListeners.size > 0
    if (wanted && !this.stopWatching) {
      const stop = this.deps.store()?.onWorkspaceSessionWritten?.((hostId) => {
        this.dirty ||= this.projecting
        if (this.commitListeners.size > 0) {
          this.touched = addDirty(this.touched, hostId)
        }
        this.schedule()
      })
      this.stopWatching = stop ?? null
    } else if (!wanted && this.stopWatching) {
      this.stopWatching()
      this.stopWatching = null
    }
  }

  private schedule(): void {
    if (!this.flushQueued) {
      this.flushQueued = true
      queueMicrotask(() => {
        this.flushQueued = false
        this.flush()
      })
    }
  }

  private projectAll(): Map<string, { layout: PublishedWorkspaceLayout; json: string }> {
    const next = new Map<string, { layout: PublishedWorkspaceLayout; json: string }>()
    const store = this.deps.store()
    if (!store) {
      return next
    }
    for (const hostId of store.getWorkspaceSessionHostIds?.() ?? []) {
      const loaded = this.readPartition(hostId)
      if (!loaded) {
        continue
      }
      for (const [key, workspace] of Object.entries(loaded.layout.workspaces)) {
        let owner: ExecutionHostId | null = null
        try {
          owner = this.deps.homeHostId(key)
        } catch {
          owner = null
        }
        if (owner !== hostId) {
          continue
        }
        const layout = publishWorkspaceLayout(workspace, hostId)
        next.set(key, { layout, json: stableJson(layout) })
      }
    }
    return next
  }

  private overlayTitles(layout: PublishedWorkspaceLayout): {
    layout: PublishedWorkspaceLayout
    liveTitles: string
  } {
    const titles = layout.tabs.flatMap((tab) =>
      (tab.terminal?.panes ?? []).map((pane) =>
        pane.ptyId ? this.deps.liveTitle(pane.ptyId) : null
      )
    )
    return {
      layout: withLiveTitles(layout, titles),
      liveTitles: JSON.stringify(titles)
    }
  }

  private flush(): void {
    const { dirty, liveDirty, touched } = this
    this.touched = null
    if (dirty || liveDirty) {
      this.dirty = false
      this.liveDirty = false
      const next = this.projectAll()
      const events: WorkspaceLayoutEvent[] = []
      for (const key of this.shown.keys()) {
        if (!next.has(key)) {
          this.shown.delete(key)
          events.push({ type: 'removed', key })
        }
      }
      for (const [key, projected] of next) {
        const previous = this.shown.get(key)
        const overlaid = this.overlayTitles(projected.layout)
        if (
          previous &&
          previous.json === projected.json &&
          previous.liveTitles === overlaid.liveTitles
        ) {
          continue
        }
        this.shown.set(key, {
          json: projected.json,
          liveTitles: overlaid.liveTitles,
          layout: overlaid.layout
        })
        events.push({ type: 'workspace', key, layout: overlaid.layout })
      }
      for (const unsequenced of events) {
        if (this.listeners.size === 0) {
          continue
        }
        const framed = { ...unsequenced, seq: ++this.seq }
        for (const listener of this.listeners) {
          try {
            listener(framed)
          } catch {
            // Isolate listener errors as WorkspaceLayoutStream does.
          }
        }
      }
    }
    if (touched !== null) {
      const commit = { hostIds: touched === 'all' ? null : [...touched] }
      for (const listener of this.commitListeners) {
        try {
          listener(commit)
        } catch {
          // Isolate commit listener errors as WorkspaceLayoutStream does.
        }
      }
    }
  }
}
