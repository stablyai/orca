import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalIdentitySource } from './terminal-identity-source'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type { TerminalHandleRetirement } from './terminal-handle-retirement'
import type { TerminalHandles } from './terminal-handles'

export type ProviderTerminalHandlesHost = {
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  /** A stopped process gives up the name an Agent-slept pane now uses. */
  releaseStoppedName(ptyId: string, handle: string): void
}

type HandleReplacementFence = {
  incarnationId: PtyIncarnationId
  staleHandles: Set<string>
  pendingRegistration: boolean
}

/** Accepts the handles a terminal provider reports, and refuses those of a process it replaced. */
export class ProviderTerminalHandles {
  // Fence predecessor aliases until the announced replacement's spawn commit binds its pane.
  private readonly replacementFences = new Map<string, HandleReplacementFence>()

  constructor(
    private readonly identity: TerminalIdentitySource,
    private readonly host: ProviderTerminalHandlesHost,
    private readonly handles: TerminalHandles,
    private readonly retirement: TerminalHandleRetirement
  ) {}

  replacementFence(ptyId: string): HandleReplacementFence | undefined {
    return this.replacementFences.get(ptyId)
  }

  forgetReplacementFence(ptyId: string): void {
    this.replacementFences.delete(ptyId)
  }

  fenceReplaced(
    ptyId: string,
    incarnationId: PtyIncarnationId,
    staleHandles: Iterable<string>,
    pendingRegistration: boolean
  ): void {
    const previous = this.replacementFences.get(ptyId)
    const merged = new Set(previous?.staleHandles)
    for (const handle of staleHandles) {
      merged.add(handle)
    }
    // Bound aliases in case a malformed provider emits an unbounded stream.
    while (merged.size > 16) {
      const oldest = merged.values().next().value
      if (typeof oldest !== 'string') {
        break
      }
      merged.delete(oldest)
    }
    this.replacementFences.set(ptyId, {
      incarnationId,
      staleHandles: merged,
      pendingRegistration
    })
  }

  register(ptyId: string, handle: string): void {
    this.host.releaseStoppedName(ptyId, handle)
    if (this.replacementFences.get(ptyId)?.staleHandles.has(handle)) {
      // The provider can replay the old env handle after announcing a new
      // incarnation. Never let that predecessor alias be reintroduced.
      return
    }
    const retained = this.identity.incarnations.get(ptyId)
    if (retained?.handle === handle) {
      this.identity.removeIncarnation(ptyId)
    } else {
      this.retirement.retireIncarnation(ptyId)
    }
    this.handles.bindPty(ptyId, handle)
    for (const leaf of this.host.getLeavesForPty(ptyId)) {
      this.handles.adoptPreAllocated(leaf)
    }
  }

  adopt(
    ptyId: string,
    handle: string | undefined,
    incarnationId?: string,
    options: { exactRestoredSurface?: boolean } = {}
  ): void {
    const trimmed = handle?.trim()
    if (!trimmed || !trimmed.startsWith('term_')) {
      return
    }
    const pty = this.identity.ptys.get(ptyId)
    const changedIncarnation = Boolean(
      incarnationId && pty?.incarnationId && incarnationId !== pty.incarnationId
    )
    if (changedIncarnation) {
      const priorHandle = this.identity.reverse.get(ptyId)
      this.retirement.retireAllOfPty(ptyId)
      // Reusing an exported handle would make stale client metadata name the replacement process.
      if (priorHandle === trimmed) {
        return
      }
    }
    if (
      this.isAdoptionBlocked(ptyId, trimmed) &&
      (!options.exactRestoredSurface ||
        !this.replaceSynthetic(ptyId, trimmed) ||
        this.isAdoptionBlocked(ptyId, trimmed))
    ) {
      return
    }
    // After runtime restart, surviving PTYs still carry their original exported handle.
    this.register(ptyId, trimmed)
  }

  private replaceSynthetic(ptyId: string, controllerHandle: string): boolean {
    // A replayed predecessor handle cannot be registered, so keep the replacement's live handle.
    if (this.replacementFences.get(ptyId)?.staleHandles.has(controllerHandle)) {
      return false
    }
    const boundHandles = new Set<string>()
    const directHandle = this.identity.reverse.get(ptyId)
    if (directHandle) {
      boundHandles.add(directHandle)
    }
    for (const [handle, record] of this.identity.handles) {
      if (record.ptyId === ptyId) {
        boundHandles.add(handle)
      } else if (handle === controllerHandle) {
        return false
      }
    }
    for (const [otherPtyId, handle] of this.identity.reverse) {
      if (otherPtyId !== ptyId && handle === controllerHandle) {
        return false
      }
    }
    for (const leaf of this.host.getLeavesForPty(ptyId)) {
      const handle = this.identity.leafHandles.get(runtimeLeafKey(leaf.tabId, leaf.leafId))
      if (handle) {
        boundHandles.add(handle)
      }
    }
    if (
      boundHandles.size === 0 ||
      [...boundHandles].some(
        (handle) => handle === controllerHandle || !this.identity.synthetic.has(handle)
      )
    ) {
      return false
    }
    this.retirement.retireAllOfPty(ptyId)
    return true
  }

  // Adoption is first-wins: re-keying strands old-handle waiters, and provider handles cannot steal another PTY's identity.
  private isAdoptionBlocked(ptyId: string, handle: string): boolean {
    if (this.identity.reverse.get(ptyId) ?? this.handles.findForPty(ptyId)) {
      return true
    }
    for (const leaf of this.host.getLeavesForPty(ptyId)) {
      const issued = this.identity.leafHandles.get(runtimeLeafKey(leaf.tabId, leaf.leafId))
      if (issued && issued !== handle) {
        return true
      }
    }
    const existingRecord = this.identity.handles.get(handle)
    if (existingRecord && existingRecord.ptyId !== ptyId) {
      return true
    }
    for (const [otherPtyId, otherHandle] of this.identity.reverse) {
      if (otherHandle === handle && otherPtyId !== ptyId) {
        return true
      }
    }
    return false
  }
}
