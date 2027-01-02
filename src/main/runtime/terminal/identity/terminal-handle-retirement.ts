import type { TerminalIdentitySource } from './terminal-identity-source'
import type { RuntimeTerminalWaiterRegistry } from '../wait/terminal-waiter-registry'

/** Takes terminal handles away when their pane or process is gone or replaced. */
export class TerminalHandleRetirement {
  constructor(
    private readonly identity: TerminalIdentitySource,
    private readonly waiters: RuntimeTerminalWaiterRegistry
  ) {}

  retireIncarnation(ptyId: string): void {
    const retained = this.identity.incarnations.get(ptyId)
    if (!retained) {
      return
    }
    this.identity.removeIncarnation(ptyId)
    // A successor that took the handle over (a slept agent's resume) keeps it; only the alias goes.
    if (this.hasMovedOnFrom(retained.handle, ptyId)) {
      return
    }
    if (this.identity.leafHandles.get(retained.leafKey) === retained.handle) {
      this.identity.unbindLeaf(retained.leafKey)
    }
    this.identity.removeHandle(retained.handle)
    this.identity.removeSynthetic(retained.handle)
  }

  clearIncarnations(): void {
    for (const retained of this.identity.incarnations.values()) {
      this.identity.removeSynthetic(retained.handle)
    }
    this.identity.clearIncarnations()
  }

  retireLeaf(leafKey: string): void {
    const handle = this.identity.leafHandles.get(leafKey)
    if (!handle) {
      return
    }
    const record = this.identity.handles.get(handle)
    const retained = record?.ptyId ? this.identity.incarnations.get(record.ptyId) : undefined
    this.identity.unbindLeaf(leafKey)
    this.identity.removeHandle(handle)
    // A pane-issued handle names its PTY incarnation, which outlives the pane: a late exit wait
    // still reads that record until it is pruned or replaced. An unknown incarnation proves no
    // continuity, so its alias goes with the pane.
    if (retained?.handle === handle && retained.incarnationId !== null) {
      return
    }
    if (record?.ptyId && retained?.handle === handle) {
      this.identity.removeIncarnation(record.ptyId)
    }
    this.identity.removeSynthetic(handle)
  }

  retireAllOfPty(ptyId: string, preserveHandle?: string): Set<string> {
    const incarnationHandle = this.identity.incarnations.get(ptyId)?.handle
    const preallocatedHandle = this.identity.reverse.get(ptyId)
    const invalidated = new Set<string>()
    if (incarnationHandle && incarnationHandle !== preserveHandle) {
      this.identity.removeIncarnation(ptyId)
      invalidated.add(incarnationHandle)
    } else if (incarnationHandle) {
      // Retain only the requested direct alias; drop incarnation-specific leaf identity.
      this.identity.removeIncarnation(ptyId)
    }
    if (preallocatedHandle && preallocatedHandle !== preserveHandle) {
      this.identity.unbindPty(ptyId)
      invalidated.add(preallocatedHandle)
    }
    for (const [handle, record] of this.identity.handles) {
      if (record.ptyId === ptyId && handle !== preserveHandle) {
        invalidated.add(handle)
      }
    }
    for (const handle of invalidated) {
      this.identity.removeHandle(handle)
      this.identity.removeSynthetic(handle)
    }
    for (const waiter of this.waiters.forPty(ptyId)) {
      // Waits end with the process they named; only the surviving alias carries its waits over.
      if (waiter.handle !== preserveHandle) {
        this.waiters.reject(waiter, 'terminal_handle_stale')
      }
    }
    for (const [leafKey, handle] of this.identity.leafHandles) {
      if (invalidated.has(handle) || (preserveHandle !== undefined && handle === preserveHandle)) {
        this.identity.unbindLeaf(leafKey)
      }
    }
    if (preserveHandle !== undefined) {
      // Only the direct alias survives incarnation changes; rebuild predecessor pane records before reuse.
      this.identity.removeHandle(preserveHandle)
      this.identity.removeSynthetic(preserveHandle)
    }
    return invalidated
  }

  /** Whether another process now holds this handle, which a stopped process only aliases. */
  hasMovedOnFrom(handle: string, ptyId: string): boolean {
    const current = this.identity.handles.get(handle)?.ptyId
    return !!current && current !== ptyId
  }
}
