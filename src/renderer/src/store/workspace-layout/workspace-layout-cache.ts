// Read-only runtime layout copy (design 3.3); the owner switch derives store slices from it.

import { sameJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutChangeFrame } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

export type WorkspaceLayoutCache = Readonly<Record<string, PublishedWorkspaceLayout>>

export const EMPTY_WORKSPACE_LAYOUT_CACHE: WorkspaceLayoutCache = {}

export type WorkspaceLayoutCacheDelta = {
  /** Prior entry for each key this frame changed or removed; empty on a no-op frame. */
  readonly previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>
  /** Whether the cache changed (and bumped its version). */
  readonly changed: boolean
}

const EMPTY_DELTA: WorkspaceLayoutCacheDelta = {
  previous: new Map(),
  changed: false
}

function setCacheEntry(
  record: Record<string, PublishedWorkspaceLayout>,
  key: string,
  layout: PublishedWorkspaceLayout
): void {
  if (key === '__proto__') {
    Object.defineProperty(record, key, {
      value: layout,
      enumerable: true,
      configurable: true,
      writable: true
    })
  } else {
    record[key] = layout
  }
}

/**
 * Mutable keyed layout cache updated in O(changed keys) per frame, paired with a monotonic version
 * for change detection so incremental frames never clone the full ~1,900-workspace map.
 * Invalid records frames throw before committing, leaving entries and version unchanged.
 */
export class MutableWorkspaceLayoutCache {
  private entries: Record<string, PublishedWorkspaceLayout> = {}
  private _size = 0
  private _version = 0

  get current(): WorkspaceLayoutCache {
    return this.entries
  }

  get size(): number {
    return this._size
  }

  get version(): number {
    return this._version
  }

  has(key: string): boolean {
    return Object.hasOwn(this.entries, key)
  }

  get(key: string): PublishedWorkspaceLayout | undefined {
    return Object.hasOwn(this.entries, key) ? this.entries[key] : undefined
  }

  apply(frame: WorkspaceLayoutChangeFrame): WorkspaceLayoutCacheDelta {
    switch (frame.type) {
      case 'workspace': {
        const existed = Object.hasOwn(this.entries, frame.key)
        const prev = existed ? this.entries[frame.key] : undefined
        setCacheEntry(this.entries, frame.key, frame.layout)
        if (!existed) {
          this._size += 1
        }
        this._version += 1
        return { previous: new Map([[frame.key, prev]]), changed: true }
      }
      case 'removed': {
        if (!Object.hasOwn(this.entries, frame.key)) {
          return EMPTY_DELTA
        }
        const prev = this.entries[frame.key]
        delete this.entries[frame.key]
        this._size -= 1
        this._version += 1
        return { previous: new Map([[frame.key, prev]]), changed: true }
      }
      case 'records': {
        if (frame.workspaces.length === 0) {
          return EMPTY_DELTA
        }
        if (frame.workspaces.length === 1) {
          const change = frame.workspaces[0]!
          const existed = Object.hasOwn(this.entries, change.key)
          const prev = existed ? this.entries[change.key] : undefined
          // Compute before mutating so an invalid record throws with the cache untouched.
          const next = applyWorkspaceLayoutRecordChange(prev, change)
          if (next) {
            setCacheEntry(this.entries, change.key, next)
            if (!existed) {
              this._size += 1
            }
          } else if (existed) {
            delete this.entries[change.key]
            this._size -= 1
          }
          this._version += 1
          return { previous: new Map([[change.key, prev]]), changed: true }
        }
        const staged = new Map<string, PublishedWorkspaceLayout | undefined>()
        const previous = new Map<string, PublishedWorkspaceLayout | undefined>()
        for (const change of frame.workspaces) {
          const current = staged.has(change.key)
            ? staged.get(change.key)
            : Object.hasOwn(this.entries, change.key)
              ? this.entries[change.key]
              : undefined
          if (!previous.has(change.key)) {
            previous.set(change.key, current)
          }
          staged.set(change.key, applyWorkspaceLayoutRecordChange(current, change))
        }
        for (const [key, layout] of staged) {
          const existed = Object.hasOwn(this.entries, key)
          if (layout) {
            setCacheEntry(this.entries, key, layout)
            if (!existed) {
              this._size += 1
            }
          } else if (existed) {
            delete this.entries[key]
            this._size -= 1
          }
        }
        this._version += 1
        return { previous, changed: true }
      }
      case 'snapshot': {
        // Keeps each equal entry, so a reconnect with unchanged data re-renders nothing.
        const next: Record<string, PublishedWorkspaceLayout> = {}
        const previous = new Map<string, PublishedWorkspaceLayout | undefined>()
        let nextSize = 0
        let changed = false
        for (const { key, layout } of frame.workspaces) {
          const cached = Object.hasOwn(this.entries, key) ? this.entries[key] : undefined
          const keep = cached !== undefined && sameJson(cached, layout)
          if (!Object.hasOwn(next, key)) {
            nextSize += 1
          }
          setCacheEntry(next, key, keep ? cached : layout)
          if (!keep) {
            changed = true
            previous.set(key, cached)
          }
        }
        if (!changed && nextSize === this._size) {
          return EMPTY_DELTA
        }
        for (const key in this.entries) {
          if (Object.hasOwn(this.entries, key) && !Object.hasOwn(next, key)) {
            previous.set(key, this.entries[key])
          }
        }
        this.entries = next
        this._size = nextSize
        this._version += 1
        return { previous, changed: true }
      }
    }
  }
}

/** Pure reference writer (design 3.3 applyFromRuntime); kept for full-recompute checks. */
export function applyLayoutFrame(
  cache: WorkspaceLayoutCache,
  frame: WorkspaceLayoutChangeFrame
): WorkspaceLayoutCache {
  switch (frame.type) {
    case 'workspace':
      // The runtime publishes a workspace only when it changed.
      return { ...cache, [frame.key]: frame.layout }
    case 'removed': {
      if (!(frame.key in cache)) {
        return cache
      }
      const { [frame.key]: _removed, ...rest } = cache
      return rest
    }
    case 'records': {
      const next: Record<string, PublishedWorkspaceLayout> = { ...cache }
      for (const change of frame.workspaces) {
        const layout = applyWorkspaceLayoutRecordChange(next[change.key], change)
        if (layout) {
          next[change.key] = layout
        } else {
          delete next[change.key]
        }
      }
      return frame.workspaces.length > 0 ? next : cache
    }
    case 'snapshot': {
      // Keeps each equal entry, so a reconnect with unchanged data re-renders nothing.
      const next: Record<string, PublishedWorkspaceLayout> = {}
      let changed = false
      for (const { key, layout } of frame.workspaces) {
        const cached = cache[key]
        const keep = cached !== undefined && sameJson(cached, layout)
        next[key] = keep ? cached : layout
        changed ||= !keep
      }
      return changed || Object.keys(next).length !== Object.keys(cache).length ? next : cache
    }
  }
}
