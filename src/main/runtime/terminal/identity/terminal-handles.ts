import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { buildLeafTerminalHandleRecord } from './terminal-handle-records'
import type { PtyIncarnationHandleRecord } from './terminal-handle-records'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { randomUUID } from 'node:crypto'
import type { TerminalIdentitySource } from './terminal-identity-source'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type { TerminalLineCursors } from '../output/terminal-line-cursors'
import type { TerminalHandleRetirement } from './terminal-handle-retirement'

export type TerminalHandlesHost = {
  readonly runtimeId: string
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  paneOf(pty: RuntimePtyWorktreeRecord): { paneKey: string | null }
  /** The handle an Agent-slept pane still answers to. */
  sleptHandleOf(leaf: RuntimeLeafRecord): string | null
  deliverPendingMail(ptyId: string): void
}

/** Issues the handles terminals answer to and binds each to its pane and process. */
export class TerminalHandles {
  constructor(
    private readonly identity: TerminalIdentitySource,
    private readonly host: TerminalHandlesHost,
    private readonly lineCursors: TerminalLineCursors,
    private readonly retirement: TerminalHandleRetirement
  ) {}

  create(): string {
    return `term_${randomUUID()}`
  }

  // Allocate before spawn so ORCA_TERMINAL_HANDLE lets agents self-identify; lazy RPC allocation reuses it.
  preAllocate(ptyId: string): string {
    const existing = this.identity.reverse.get(ptyId)
    if (existing) {
      return existing
    }
    const handle = this.create()
    this.bindPty(ptyId, handle)
    return handle
  }

  issueLeaf(leaf: RuntimeLeafRecord, context?: TerminalIdentityReadContext): string {
    const retained = leaf.ptyId ? this.identity.incarnations.get(leaf.ptyId)?.handle : undefined
    const handle = this.issueLeafRecord(leaf)
    if (retained) {
      context?.changedHandle(retained)
    }
    context?.changedHandle(handle)
    return handle
  }

  private issueLeafRecord(leaf: RuntimeLeafRecord): string {
    const leafKey = runtimeLeafKey(leaf.tabId, leaf.leafId)
    const existingHandle = this.identity.leafHandles.get(leafKey)
    const existingRecord = existingHandle ? this.identity.handles.get(existingHandle) : undefined
    if (
      existingHandle &&
      existingRecord &&
      existingRecord.rendererGraphEpoch === this.identity.rendererGraphEpoch &&
      existingRecord.ptyId === leaf.ptyId &&
      existingRecord.ptyGeneration === leaf.ptyGeneration
    ) {
      return existingHandle
    }

    // An Agent-slept pane keeps its name across graph epochs and restarts.
    const sleptHandle = this.host.sleptHandleOf(leaf)
    if (sleptHandle) {
      return sleptHandle
    }
    // Certified exit clears the pane pty; keep the finished command's handle.
    if (
      existingHandle &&
      existingRecord &&
      !leaf.ptyId &&
      existingRecord.rendererGraphEpoch === this.identity.rendererGraphEpoch
    ) {
      return existingHandle
    }
    const preAllocatedHandle = this.adoptPreAllocated(leaf)
    if (preAllocatedHandle) {
      return preAllocatedHandle
    }
    const incarnationId = leaf.ptyId
      ? (this.identity.ptys.get(leaf.ptyId)?.incarnationId ?? null)
      : null
    const retained = leaf.ptyId ? this.identity.incarnations.get(leaf.ptyId) : undefined
    if (retained && leaf.ptyId && retained.incarnationId !== incarnationId) {
      this.retirement.retireIncarnation(leaf.ptyId)
    } else if (retained) {
      this.bindIncarnation(retained, leaf)
      return retained.handle
    }
    const handle = `term_${randomUUID()}`
    this.identity.addSynthetic(handle)
    this.identity.setHandle(
      handle,
      buildLeafTerminalHandleRecord(
        handle,
        this.host.runtimeId,
        this.identity.rendererGraphEpoch,
        leaf
      )
    )
    this.identity.bindLeaf(leafKey, handle)
    if (leaf.ptyId) {
      this.identity.setIncarnation(leaf.ptyId, { handle, incarnationId, leafKey })
      this.wakeMail(leaf.ptyId)
    }
    return handle
  }

  issuePty(pty: RuntimePtyWorktreeRecord, context?: TerminalIdentityReadContext): string {
    const handle = this.issuePtyRecord(pty, context)
    // An unbound terminal retains its issued pane stamp for recovery, including after replacement.
    const record = this.identity.handles.get(handle)
    const issuedForPaneKey =
      record && (context ? context.paneOf(pty) : this.host.paneOf(pty)).paneKey
    if (record && issuedForPaneKey && record.issuedForPaneKey !== issuedForPaneKey) {
      this.identity.setHandle(handle, { ...record, issuedForPaneKey })
    }
    context?.changedHandle(handle)
    context?.changedReverseBinding(pty.ptyId)
    return handle
  }

  private issuePtyRecord(
    pty: RuntimePtyWorktreeRecord,
    context?: TerminalIdentityReadContext
  ): string {
    const retained = this.identity.incarnations.get(pty.ptyId)
    // A paneless alias only answers exit waits; the terminal itself gets its own handle, as unshown terminals do.
    if (
      retained?.incarnationId === pty.incarnationId &&
      this.host.getLeavesForPty(pty.ptyId).length > 0
    ) {
      return retained.handle
    }
    const existingHandle =
      this.identity.reverse.get(pty.ptyId) ?? this.findForPty(pty.ptyId, context)
    if (existingHandle) {
      const existingRecord = this.identity.handles.get(existingHandle)
      if (
        existingRecord &&
        existingRecord.runtimeId === this.host.runtimeId &&
        existingRecord.ptyId === pty.ptyId
      ) {
        this.bindPty(pty.ptyId, existingHandle)
        return existingHandle
      }
      // A stopped process whose successor took over its handle (a slept agent's resume) answers to
      // that handle; re-issuing it would point the handle back at the stopped process.
      if (this.answersToSuccessor(pty, existingHandle)) {
        return existingHandle
      }
    }

    const handle = existingHandle ?? `term_${randomUUID()}`
    if (!existingHandle) {
      this.identity.addSynthetic(handle)
    }
    const syntheticId = `pty:${pty.ptyId}`
    this.identity.setHandle(handle, {
      handle,
      runtimeId: this.host.runtimeId,
      rendererGraphEpoch: this.identity.rendererGraphEpoch,
      worktreeId: pty.worktreeId,
      tabId: syntheticId,
      leafId: syntheticId,
      ptyId: pty.ptyId,
      ptyGeneration: 0
    })
    this.bindPty(pty.ptyId, handle)
    return handle
  }

  /** A stopped process still aliasing the handle its successor took over answers to that handle. */
  private answersToSuccessor(pty: RuntimePtyWorktreeRecord, handle: string): boolean {
    return (
      !pty.connected &&
      this.identity.reverse.get(pty.ptyId) === handle &&
      this.retirement.hasMovedOnFrom(handle, pty.ptyId)
    )
  }

  findForPty(ptyId: string, context?: TerminalIdentityReadContext): string | null {
    const candidates = context ? context.syntheticHandles(ptyId) : this.identity.handles.keys()
    for (const handle of candidates) {
      const record = this.identity.handles.get(handle)
      if (!record) {
        continue
      }
      if (
        record.runtimeId === this.host.runtimeId &&
        record.ptyId === ptyId &&
        record.tabId.startsWith('pty:')
      ) {
        return handle
      }
    }
    return null
  }

  bindPty(ptyId: string, handle: string): void {
    if (this.identity.reverse.get(ptyId) !== handle) {
      this.lineCursors.continueHandle(handle, ptyId)
      this.identity.bindPty(ptyId, handle)
      this.wakeMail(ptyId)
    }
  }

  /** Mail waits for a PTY's handle, so every new one is that PTY's delivery edge. */
  private wakeMail(ptyId: string): void {
    // Deferred so issuance inside a read (a terminal list) never types mid-read.
    queueMicrotask(() => this.host.deliverPendingMail(ptyId))
  }

  private bindIncarnation(retained: PtyIncarnationHandleRecord, leaf: RuntimeLeafRecord): void {
    const leafKey = runtimeLeafKey(leaf.tabId, leaf.leafId)
    if (retained.leafKey !== leafKey) {
      if (this.identity.leafHandles.get(retained.leafKey) === retained.handle) {
        this.identity.unbindLeaf(retained.leafKey)
      }
      this.identity.setIncarnationLeaf(retained, leafKey)
    }
    this.identity.setHandle(
      retained.handle,
      buildLeafTerminalHandleRecord(
        retained.handle,
        this.host.runtimeId,
        this.identity.rendererGraphEpoch,
        leaf,
        this.identity.handles.get(retained.handle)
      )
    )
    this.identity.bindLeaf(leafKey, retained.handle)
  }

  reconcileIncarnations(): void {
    for (const [ptyId, retained] of this.identity.incarnations) {
      const pty = this.identity.ptys.get(ptyId)
      const leaves = this.host.getLeavesForPty(ptyId)
      // Learning a previously unknown incarnation fences the handle; only known-to-different means replacement.
      const incarnationReplaced =
        retained.incarnationId !== null &&
        pty !== undefined &&
        pty.incarnationId !== retained.incarnationId
      if (!pty || incarnationReplaced || leaves.length > 1) {
        this.retirement.retireIncarnation(ptyId)
        continue
      }
      // No pane shows it: a known incarnation keeps naming the process for exit waits beside the
      // terminal's own handle, and binds no surface; an unknown one proves nothing to keep.
      if (leaves.length === 0) {
        if (retained.incarnationId === null) {
          this.retirement.retireIncarnation(ptyId)
        }
        continue
      }
      if (this.identity.reverse.has(ptyId)) {
        this.retirement.retireIncarnation(ptyId)
        continue
      }
      this.identity.setIncarnationProcess(retained, pty.incarnationId)
      this.bindIncarnation(retained, leaves[0])
    }
  }

  adoptPreAllocated(leaf: RuntimeLeafRecord): string | null {
    if (!leaf.ptyId) {
      return null
    }
    const preAllocated = this.identity.reverse.get(leaf.ptyId)
    if (!preAllocated) {
      return null
    }
    const leafKey = runtimeLeafKey(leaf.tabId, leaf.leafId)
    this.identity.setHandle(
      preAllocated,
      buildLeafTerminalHandleRecord(
        preAllocated,
        this.host.runtimeId,
        this.identity.rendererGraphEpoch,
        leaf,
        this.identity.handles.get(preAllocated)
      )
    )
    this.identity.bindLeaf(leafKey, preAllocated)
    return preAllocated
  }

  adoptFirstPtyForLeaf(leafKey: string, ptyId: string | null, ptyGeneration: number): boolean {
    const handle = this.identity.leafHandles.get(leafKey)
    const record = handle ? this.identity.handles.get(handle) : null
    if (!handle || !record || record.ptyId !== null || ptyId === null) {
      return false
    }
    this.identity.setHandle(handle, { ...record, ptyId, ptyGeneration })
    return true
  }

  existingForPty(ptyId: string): string[] {
    const leaves = this.host.getLeavesForPty(ptyId)
    const handles = new Set(
      leaves
        .map((leaf) => this.identity.leafHandles.get(runtimeLeafKey(leaf.tabId, leaf.leafId)))
        .filter((handle): handle is string => handle !== undefined)
    )
    const runtimeHandle = this.identity.reverse.get(ptyId)
    if (runtimeHandle) {
      handles.add(runtimeHandle)
    }
    // A paneless alias names the process for exit waits only, not as one of its control handles.
    const incarnationHandle =
      leaves.length > 0 ? this.identity.incarnations.get(ptyId)?.handle : undefined
    if (incarnationHandle) {
      handles.add(incarnationHandle)
    }
    return [...handles].sort()
  }
}
