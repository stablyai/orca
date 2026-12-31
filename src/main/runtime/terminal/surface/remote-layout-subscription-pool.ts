// Remote layout.subscribe pool: tracks remote subscribers, overlays attachable PublishedPane.terminalHandle, and emits gapless records on handle/liveness changes.

import { isLayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { isMainLayoutCacheOracleEnabled } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import {
  RemoteShownLayouts,
  verifyRemoteShownAgainstFullRecompute,
  type RemoteGroupIds,
  type RemotePaneHandleResolution,
  type RemotePaneHandleResolver
} from './remote-pane-handles'
import type { LayoutListener } from './window-layout-subscription-pool'

export type RemoteTerminalHandleLookup<
  TPty extends { connected: boolean; lastExitCode: number | null }
> = {
  pty: TPty | undefined
  verdictStatus: string | undefined
  issueHandle: (pty: TPty) => string
  resolveLiveLeafPtyId: (handle: string) => string | null | undefined
}

/** Resolve an attachable remote terminalHandle for a live bound PTY, or none so dead/unstarted PTYs stay startable. */
export function resolveRemotePaneTerminalHandle<
  TPty extends { connected: boolean; lastExitCode: number | null }
>(lookup: RemoteTerminalHandleLookup<TPty>, ptyId: string): RemotePaneHandleResolution {
  if (lookup.verdictStatus === 'exited' || !lookup.pty || !lookup.pty.connected) {
    return { kind: 'none' }
  }
  // issueHandle may lazily mint a stable handle on first issue (mutating identity); the pool's projecting guard stops re-entry.
  const handle = lookup.issueHandle(lookup.pty)
  try {
    return lookup.resolveLiveLeafPtyId(handle) === ptyId
      ? { kind: 'ready', handle }
      : { kind: 'none' }
  } catch {
    return { kind: 'none' }
  }
}

export type LayoutStreamSubscription = {
  snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
  seq: number
  epoch: string
  unsubscribe: () => void
}

export class RemoteLayoutSubscriptionPool {
  readonly listeners = new Set<LayoutListener>()
  private readonly invalidations = new Map<LayoutListener, () => void>()
  private readonly shown = new RemoteShownLayouts()
  private dirtyRefs = new Set<string>()
  private recheckAll = false
  private projecting = false

  constructor(
    private readonly deps: {
      readonly epoch: string
      readonly resolver: RemotePaneHandleResolver | undefined
      readonly groupIds?: RemoteGroupIds
      readonly getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
      readonly shownEntries: () => ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>
      readonly keysForRef: (ref: string) => Iterable<string>
      readonly logFailure: (what: string, error: unknown) => void
    }
  ) {}

  get size(): number {
    return this.listeners.size
  }

  get active(): boolean {
    return this.deps.resolver !== undefined
  }

  get hasDirty(): boolean {
    return this.dirtyRefs.size > 0 || this.recheckAll
  }

  subscribe(
    listener: LayoutListener,
    prepare: () => number,
    onDetached: () => void,
    onInvalidated?: () => void
  ): {
    snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
    seq: number
    epoch: string
    unsubscribe: () => void
  } {
    const seq = prepare()
    const { snapshot, detach } = this.attach(listener)
    if (onInvalidated) {
      this.invalidations.set(listener, onInvalidated)
    }
    return {
      snapshot,
      seq,
      epoch: this.deps.epoch,
      unsubscribe: () => {
        if (detach()) {
          this.invalidations.delete(listener)
          onDetached()
        }
      }
    }
  }

  flushOnly(
    dirty: { refs: ReadonlySet<string>; recheckAll: boolean },
    nextSeq: () => number,
    notifyLocalEmpty: (event: WorkspaceLayoutStreamEvent) => void
  ): void {
    if (this.listeners.size === 0 || (dirty.refs.size === 0 && !dirty.recheckAll)) {
      return
    }
    try {
      const workspaces = this.projectChanges([], [], dirty, false, 'reconcile-remote-handles')
      if (workspaces.length === 0) {
        return
      }
      const seq = nextSeq()
      notifyLocalEmpty({ type: 'records', epoch: this.deps.epoch, seq, workspaces: [] })
      this.deliver(seq, workspaces)
    } catch (error) {
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isLayoutCacheOracleError(error)
      ) {
        throw error
      }
      this.markRecheckAll()
      this.deps.logFailure('remote handles', error)
      this.invalidate()
    }
  }

  invalidate(): void {
    for (const invalidate of this.invalidations.values()) {
      try {
        invalidate()
      } catch (error) {
        this.deps.logFailure('remote invalidation', error)
      }
    }
  }

  markDirty(ref?: string): boolean {
    if (!this.deps.resolver || this.listeners.size === 0 || this.projecting) {
      return false
    }
    if (ref === undefined) {
      this.recheckAll = true
    } else {
      this.dirtyRefs.add(ref)
    }
    return true
  }

  markRecheckAll(): void {
    this.recheckAll = true
  }

  clear(): void {
    this.shown.clear()
    this.dirtyRefs.clear()
    this.recheckAll = false
    this.invalidations.clear()
  }

  attach(listener: LayoutListener): {
    snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
    detach: () => boolean
  } {
    const resolver = this.deps.resolver!
    if (this.listeners.size === 0) {
      this.withProjection(() =>
        this.shown.syncFromShown(this.deps.shownEntries(), resolver, this.deps.groupIds)
      )
    }
    this.listeners.add(listener)
    return {
      snapshot: this.shown.snapshot(),
      detach: () => {
        if (!this.listeners.delete(listener)) {
          return false
        }
        if (this.listeners.size === 0) {
          this.clear()
        }
        return true
      }
    }
  }

  takeDirty(): { refs: ReadonlySet<string>; recheckAll: boolean } {
    const refs = this.dirtyRefs
    const recheckAll = this.recheckAll
    this.dirtyRefs = new Set()
    this.recheckAll = false
    return { refs, recheckAll }
  }

  projectChanges(
    removed: readonly string[],
    changedKeys: Iterable<string>,
    dirty: { refs: ReadonlySet<string>; recheckAll: boolean },
    forceAll: boolean,
    phase: string,
    onlyGroupChanges = false
  ): WorkspaceLayoutRecordChange[] {
    const resolver = this.deps.resolver
    if (this.listeners.size === 0 || !resolver) {
      return []
    }
    const candidates = new Set<string>()
    if (dirty.recheckAll || forceAll) {
      for (const key of this.deps.shownEntries().keys()) {
        candidates.add(key)
      }
      for (const key of this.shown.keys()) {
        candidates.add(key)
      }
    } else {
      for (const key of changedKeys) {
        candidates.add(key)
      }
      for (const ref of dirty.refs) {
        for (const key of this.deps.keysForRef(ref)) {
          candidates.add(key)
        }
      }
    }
    return this.withProjection(() => {
      const changes = this.shown.applyChanges({
        removed,
        candidateKeys: candidates,
        getShownLayout: this.deps.getShownLayout,
        resolve: resolver,
        groupIds: this.deps.groupIds,
        onlyGroupChanges
      })
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isMainLayoutCacheOracleEnabled()
      ) {
        verifyRemoteShownAgainstFullRecompute(
          this.shown.readEntries(),
          this.deps.shownEntries(),
          resolver,
          phase,
          this.deps.groupIds
        )
      }
      return changes
    })
  }

  projectOwnerChange(keys: Iterable<string>): WorkspaceLayoutRecordChange[] {
    try {
      return this.projectChanges(
        [],
        keys,
        { refs: new Set(), recheckAll: false },
        false,
        'owner-change',
        true
      )
    } catch (error) {
      this.markRecheckAll()
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isLayoutCacheOracleError(error)
      ) {
        throw error
      }
      this.deps.logFailure('remote owner change', error)
      this.invalidate()
      return []
    }
  }

  deliver(seq: number, workspaces: WorkspaceLayoutRecordChange[]): void {
    if (this.listeners.size === 0) {
      return
    }
    const event: WorkspaceLayoutStreamEvent = {
      type: 'records',
      epoch: this.deps.epoch,
      seq,
      workspaces
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        this.deps.logFailure('remote listener', error)
      }
    }
  }

  private withProjection<T>(fn: () => T): T {
    this.projecting = true
    try {
      return fn()
    } finally {
      this.projecting = false
    }
  }
}
