// In-memory layout cache for one paired server's single upstream layout.subscribe stream.
// Never written to profile-state.db runtime:* partitions; feeds window fanout and splitWorkspaceLayoutPort.

import {
  LAYOUT_CACHE_ORACLE_ENV,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '#shared/workspace-layout/layout-cache-oracle-diff'
import {
  filterUnknownServerTabKinds,
  serverLayoutForDesktop
} from '#shared/workspace-layout/published-layout/server-layout-ids'
import { workspaceLayoutFromPublished } from '#shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout,
  type IndexedLayoutRecords,
  type WorkspaceLayoutRecordChange
} from '#shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  WorkspaceLayoutChangeFrame,
  WorkspaceLayoutSnapshotEntry
} from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { errorMessage } from '#shared/errors/error-message'
import {
  verifyRemoteCacheIndexes,
  verifyRemoteDesktopTranslation
} from './remote-server-layout-cache-oracle'
import {
  createDesktopOnlyLayoutMap,
  DesktopOnlyBrowserTabGroupCache
} from './remote-server-desktop-only-index'
import type {
  DesktopTranslatedLayout,
  RemoteCacheApplyResult,
  RemoteServerStreamStatus
} from './remote-server-layout-types'

export type { DesktopTranslatedLayout, RemoteCacheApplyResult, RemoteServerStreamStatus }
export { verifyRemoteServerLayoutCacheOracle } from './remote-server-layout-cache-oracle'

type DesktopCacheEntry = {
  readonly translated: DesktopTranslatedLayout
  readonly shown: PublishedWorkspaceLayout
}

export class RemoteServerLayoutCache {
  private readonly layouts = createDesktopOnlyLayoutMap()
  private readonly indexed = new Map<string, IndexedLayoutRecords | null>()
  private readonly desktop = new Map<string, DesktopCacheEntry>()
  private readonly desktopOnlyGroups = new DesktopOnlyBrowserTabGroupCache()
  private readonly warned = new Set<string>()
  private _status: RemoteServerStreamStatus = 'connecting'
  private _epoch: string | undefined
  private _runtimeId: string | undefined
  private _seq: number | undefined
  private _hadLiveSnapshot = false

  constructor(readonly environmentId: string) {}

  get status(): RemoteServerStreamStatus {
    return this._status
  }

  /** The server run that sent the snapshot. */
  get runtimeId(): string | undefined {
    return this._runtimeId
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

  desktopOnlyBrowserTabWorkspaces(browserTabId: string): ReadonlySet<string> {
    return this.layouts.keysFor(browserTabId)
  }

  desktopOnlyBrowserTabGroupId(key: string, browserTabId: string): string | undefined {
    return this.desktopOnlyGroups.groupIdFor(key, this.layouts.get(key), browserTabId)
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
    const entry = this.desktopEntry(key)
    if (!entry) {
      return undefined
    }
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      process.env[LAYOUT_CACHE_ORACLE_ENV] === '1' &&
      this.layouts.size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
    ) {
      verifyRemoteDesktopTranslation(this, key, entry.translated)
    }
    return entry.translated
  }

  serverTabId(key: string, desktopTabId: string): string | null {
    const entry = this.desktopEntry(key)
    const index = entry?.translated.published.tabs.findIndex((tab) => tab.id === desktopTabId) ?? -1
    return index === -1 ? null : (entry?.shown.tabs[index]?.id ?? null)
  }

  desktopTabId(key: string, serverTabId: string): string {
    const entry = this.desktopEntry(key)
    const index = entry?.shown.tabs.findIndex((tab) => tab.id === serverTabId) ?? -1
    return index === -1 ? serverTabId : (entry?.translated.published.tabs[index]?.id ?? serverTabId)
  }

  private desktopEntry(key: string): DesktopCacheEntry | undefined {
    const raw = this._hadLiveSnapshot ? this.layouts.get(key) : undefined
    if (!raw) {
      return undefined
    }
    const existing = this.desktop.get(key)
    if (existing) {
      return existing
    }
    try {
      const { layout: shown, droppedKinds } = filterUnknownServerTabKinds(raw)
      for (const kind of droppedKinds) {
        const warnKey = `kind\0${key}\0${kind}`
        if (!this.warned.has(warnKey)) {
          this.warned.add(warnKey)
          console.warn(
            `[remote-layout-cache] dropping unknown tab kind "${kind}" from ${this.environmentId} workspace ${key}`
          )
        }
      }
      const published = serverLayoutForDesktop(shown, this.environmentId, () => false)
      const entry: DesktopCacheEntry = {
        translated: { published, layout: workspaceLayoutFromPublished(published) },
        shown
      }
      this.desktop.set(key, entry)
      return entry
    } catch (error) {
      const warnKey = `fail\0${key}`
      if (!this.warned.has(warnKey)) {
        this.warned.add(warnKey)
        console.warn(`[remote-layout-cache] skipping unprojectable workspace ${key}:`, error)
      }
      return undefined
    }
  }

  private applySnapshot(
    frame: Extract<WorkspaceLayoutChangeFrame, { type: 'snapshot' }>
  ): RemoteCacheApplyResult {
    this._runtimeId = frame.sourceRuntimeId
    const liveEpoch =
      this._hadLiveSnapshot &&
      this._epoch !== undefined &&
      frame.epoch !== undefined &&
      frame.epoch === this._epoch
        ? frame.epoch
        : undefined
    if (liveEpoch === undefined) {
      this.layouts.clear()
      this.indexed.clear()
      this.desktop.clear()
      this.desktopOnlyGroups.clear()
      for (const { key, layout } of frame.workspaces) {
        this.setWorkspace(key, layout)
      }
      this._epoch = frame.epoch
      this._seq = frame.seq
      this._status = 'live'
      this._hadLiveSnapshot = true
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
      this.desktopOnlyGroups.delete(key)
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
        return { kind: 'resync', reason: errorMessage(error) }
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
      process.env[LAYOUT_CACHE_ORACLE_ENV] === '1' &&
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
    this.desktopOnlyGroups.delete(key)
  }

  private deleteWorkspace(key: string): void {
    this.layouts.delete(key)
    this.indexed.delete(key)
    this.desktop.delete(key)
    this.desktopOnlyGroups.delete(key)
  }
}
