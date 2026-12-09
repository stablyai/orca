// In-memory layout cache for one paired server's single upstream layout.subscribe stream.
// Never written to profile-state.db runtime:* partitions; feeds window fanout and splitWorkspaceLayoutPort.

import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { serverLayoutForDesktop } from '../../../shared/workspace-layout/published-layout/server-layout-ids'
import { workspaceLayoutFromPublished } from '../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout,
  type IndexedLayoutRecords,
  type WorkspaceLayoutRecordChange
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  WorkspaceLayoutChangeFrame,
  WorkspaceLayoutSnapshotEntry
} from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  stripLivePaneBindings,
  verifyRemoteCacheIndexes
} from './remote-server-layout-cache-oracle'

export { verifyRemoteServerLayoutCacheOracle } from './remote-server-layout-cache-oracle'

export type RemoteServerStreamStatus = 'connecting' | 'live' | 'reconnecting' | 'refused' | 'closed'

export type RemoteCacheApplyResult =
  | {
      readonly kind: 'reset'
      readonly epoch?: string
      readonly seq?: number
      readonly workspaces: WorkspaceLayoutSnapshotEntry[]
    }
  | {
      readonly kind: 'records'
      readonly epoch: string
      readonly seq: number
      readonly workspaces: WorkspaceLayoutRecordChange[]
    }
  | {
      readonly kind: 'workspace'
      readonly key: string
      readonly layout: PublishedWorkspaceLayout
      readonly seq?: number
    }
  | { readonly kind: 'removed'; readonly key: string; readonly seq?: number }
  | { readonly kind: 'resync'; readonly reason: string }

export type DesktopTranslatedLayout = {
  readonly published: PublishedWorkspaceLayout
  readonly layout: WorkspaceLayout
}

export class RemoteServerLayoutCache {
  private readonly layouts = new Map<string, PublishedWorkspaceLayout>()
  private readonly indexed = new Map<string, IndexedLayoutRecords | null>()
  private readonly desktop = new Map<string, DesktopTranslatedLayout>()
  private _status: RemoteServerStreamStatus = 'connecting'
  private _epoch: string | undefined
  private _seq: number | undefined
  private _hadLiveSnapshot = false
  private _lastSeenOnly = false

  constructor(readonly environmentId: string) {}

  get status(): RemoteServerStreamStatus {
    return this._status
  }
  get epoch(): string | undefined {
    return this._epoch
  }
  get seq(): number | undefined {
    return this._seq
  }
  get hadLiveSnapshot(): boolean {
    return this._hadLiveSnapshot
  }
  get lastSeenOnly(): boolean {
    return this._lastSeenOnly
  }

  get(key: string): PublishedWorkspaceLayout | undefined {
    return this.layouts.get(key)
  }

  keys(): string[] {
    return [...this.layouts.keys()]
  }

  snapshot(): WorkspaceLayoutSnapshotEntry[] {
    return [...this.layouts.entries()].map(([key, layout]) => ({ key, layout }))
  }

  indexedFor(key: string): IndexedLayoutRecords | null | undefined {
    return this.indexed.get(key)
  }

  markConnecting(): void {
    this._status = 'connecting'
  }

  /** Transient disconnect: keep cached layouts read-only; never wipe tabs. */
  markReconnecting(): void {
    this._status = 'reconnecting'
  }

  markRefused(): void {
    this._status = 'refused'
  }

  markClosed(): void {
    this._status = 'closed'
  }

  /** Seed display-only offline tabs before the first server snapshot; never feeds ownership ports. */
  seedLastSeenSnapshot(workspaces: readonly WorkspaceLayoutSnapshotEntry[]): void {
    if (this._hadLiveSnapshot) {
      return
    }
    this.layouts.clear()
    this.indexed.clear()
    this.desktop.clear()
    for (const { key, layout } of workspaces) {
      const displayOnly = stripLivePaneBindings(layout)
      this.layouts.set(key, displayOnly)
      this.indexed.set(key, indexPublishedLayout(displayOnly))
    }
    this._lastSeenOnly = this.layouts.size > 0
  }

  exportLastSeenSnapshot(): WorkspaceLayoutSnapshotEntry[] {
    return [...this.layouts.entries()].map(([key, layout]) => ({
      key,
      layout: stripLivePaneBindings(layout)
    }))
  }

  applyFrame(frame: WorkspaceLayoutChangeFrame): RemoteCacheApplyResult {
    switch (frame.type) {
      case 'snapshot':
        return this.applySnapshot(frame)
      case 'records':
        return this.applyRecords(frame)
      case 'workspace':
        this.setWorkspace(frame.key, frame.layout)
        this._seq = frame.seq
        this._status = 'live'
        return { kind: 'workspace', key: frame.key, layout: frame.layout, seq: frame.seq }
      case 'removed':
        this.deleteWorkspace(frame.key)
        this._seq = frame.seq
        this._status = 'live'
        return { kind: 'removed', key: frame.key, seq: frame.seq }
    }
  }

  desktopLayout(key: string): DesktopTranslatedLayout | undefined {
    if (!this._hadLiveSnapshot || this._lastSeenOnly) {
      return undefined
    }
    const raw = this.layouts.get(key)
    if (!raw) {
      return undefined
    }
    let cached = this.desktop.get(key)
    if (!cached) {
      const published = serverLayoutForDesktop(
        raw,
        this.environmentId,
        () => null,
        () => false,
        true
      )
      cached = { published, layout: workspaceLayoutFromPublished(published) }
      this.desktop.set(key, cached)
    }
    return cached
  }

  serverTabId(key: string, desktopTabId: string): string | null {
    const raw = this.layouts.get(key)
    const translated = this.desktopLayout(key)
    if (!raw || !translated) {
      return null
    }
    const index = translated.published.tabs.findIndex((tab) => tab.id === desktopTabId)
    return index === -1 ? null : (raw.tabs[index]?.id ?? null)
  }

  desktopTabId(key: string, serverTabId: string): string {
    const raw = this.layouts.get(key)
    const translated = this.desktopLayout(key)
    if (!raw || !translated) {
      return serverTabId
    }
    const index = raw.tabs.findIndex((tab) => tab.id === serverTabId)
    return index === -1 ? serverTabId : (translated.published.tabs[index]?.id ?? serverTabId)
  }

  private applySnapshot(
    frame: Extract<WorkspaceLayoutChangeFrame, { type: 'snapshot' }>
  ): RemoteCacheApplyResult {
    const liveEpoch =
      this._hadLiveSnapshot &&
      !this._lastSeenOnly &&
      this._epoch !== undefined &&
      frame.epoch !== undefined &&
      frame.epoch === this._epoch
        ? frame.epoch
        : undefined
    if (liveEpoch === undefined) {
      this.layouts.clear()
      this.indexed.clear()
      this.desktop.clear()
      for (const { key, layout } of frame.workspaces) {
        this.setWorkspace(key, layout)
      }
      this._epoch = frame.epoch
      this._seq = frame.seq
      this._status = 'live'
      this._hadLiveSnapshot = true
      this._lastSeenOnly = false
      return {
        kind: 'reset',
        ...(frame.epoch !== undefined ? { epoch: frame.epoch } : {}),
        ...(frame.seq !== undefined ? { seq: frame.seq } : {}),
        workspaces: frame.workspaces
      }
    }
    const nextByKey = new Map(frame.workspaces.map((entry) => [entry.key, entry.layout]))
    const changes: WorkspaceLayoutRecordChange[] = []
    for (const key of this.layouts.keys()) {
      if (!nextByKey.has(key)) {
        this.deleteWorkspace(key)
        changes.push({ key, change: 'removed' })
      }
    }
    for (const [key, layout] of nextByKey) {
      const beforeIndex = this.indexed.get(key) ?? null
      const afterIndex = indexPublishedLayout(layout)
      const diff = diffPublishedLayouts(key, beforeIndex, afterIndex, layout)
      this.layouts.set(key, layout)
      this.indexed.set(key, afterIndex)
      if (diff) {
        this.desktop.delete(key)
        changes.push(diff)
      }
    }
    this._seq = frame.seq
    this._status = 'live'
    return { kind: 'records', epoch: liveEpoch, seq: frame.seq ?? 0, workspaces: changes }
  }

  private applyRecords(
    frame: Extract<WorkspaceLayoutChangeFrame, { type: 'records' }>
  ): RemoteCacheApplyResult {
    if (
      this._status !== 'live' ||
      !this._hadLiveSnapshot ||
      this._epoch !== frame.epoch ||
      this._seq === undefined ||
      frame.seq !== this._seq + 1
    ) {
      return {
        kind: 'resync',
        reason: `records frame ${frame.seq} (${frame.epoch}) after ${this._seq ?? 'none'} (${this._epoch ?? 'none'})`
      }
    }
    const staged = new Map<string, PublishedWorkspaceLayout | null>()
    for (const change of frame.workspaces) {
      if (change.change === 'removed') {
        staged.set(change.key, null)
        continue
      }
      if (change.change === 'layout') {
        staged.set(change.key, change.layout)
        continue
      }
      const current = staged.has(change.key)
        ? (staged.get(change.key) ?? undefined)
        : this.layouts.get(change.key)
      try {
        const applied = applyWorkspaceLayoutRecordChange(current, change)
        if (!applied) {
          return { kind: 'resync', reason: `empty records apply for ${change.key}` }
        }
        staged.set(change.key, applied)
      } catch (error) {
        return { kind: 'resync', reason: error instanceof Error ? error.message : String(error) }
      }
    }
    for (const [key, layout] of staged) {
      if (layout === null) {
        this.deleteWorkspace(key)
      } else {
        this.setWorkspace(key, layout)
      }
    }
    this._seq = frame.seq
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      this.layouts.size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
    ) {
      verifyRemoteCacheIndexes(this, staged.keys())
    }
    return { kind: 'records', epoch: frame.epoch, seq: frame.seq, workspaces: frame.workspaces }
  }

  private setWorkspace(key: string, layout: PublishedWorkspaceLayout): void {
    this.layouts.set(key, layout)
    this.indexed.set(key, indexPublishedLayout(layout))
    this.desktop.delete(key)
  }

  private deleteWorkspace(key: string): void {
    this.layouts.delete(key)
    this.indexed.delete(key)
    this.desktop.delete(key)
  }
}
