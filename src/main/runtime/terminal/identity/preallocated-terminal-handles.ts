import type { OrcaRuntimeWithBindPtyIncarnationHandle } from './terminal-handle-bindings'
import type { OrcaRuntimeWithInvalidateAllHandlesForPty } from '../lifecycle/pty-handle-invalidation'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { randomUUID } from 'node:crypto'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import { sleptCursorCount } from '../recovery/slept-agent-terminal-read'
import { SleptLeafHandles } from '../../session-graph/slept-leaf-handles'
import type { SleptMailRecord } from '../../orchestration/mailbox/routing/mail-wake-obligation'
import { RuntimeMobileSessionTabSubscriptions } from '../../session-tabs/publication/mobile-session-tab-subscriptions'

export abstract class RuntimePreallocatedTerminalHandles extends RuntimeMobileSessionTabSubscriptions {
  protected abstract getOrCreatePtyWorktreeRecord(ptyId: string): RuntimePtyWorktreeRecord | null

  protected abstract deliverPendingMessagesForPty(ptyId: string): void
  protected abstract sleepingMailRecord(paneKey: string): SleptMailRecord | null

  protected abstract invalidatePtyIncarnationHandle(
    ...args: Parameters<OrcaRuntimeWithBindPtyIncarnationHandle['invalidatePtyIncarnationHandle']>
  ): ReturnType<OrcaRuntimeWithBindPtyIncarnationHandle['invalidatePtyIncarnationHandle']>

  protected abstract invalidateAllHandlesForPty(
    ...args: Parameters<OrcaRuntimeWithInvalidateAllHandlesForPty['invalidateAllHandlesForPty']>
  ): ReturnType<OrcaRuntimeWithInvalidateAllHandlesForPty['invalidateAllHandlesForPty']>

  protected abstract isTerminalHandleAdoptionBlocked(
    ...args: Parameters<
      OrcaRuntimeWithInvalidateAllHandlesForPty['isTerminalHandleAdoptionBlocked']
    >
  ): ReturnType<OrcaRuntimeWithInvalidateAllHandlesForPty['isTerminalHandleAdoptionBlocked']>

  protected abstract replaceSyntheticTerminalHandlesForRestoredPty(
    ...args: Parameters<
      OrcaRuntimeWithInvalidateAllHandlesForPty['replaceSyntheticTerminalHandlesForRestoredPty']
    >
  ): ReturnType<
    OrcaRuntimeWithInvalidateAllHandlesForPty['replaceSyntheticTerminalHandlesForRestoredPty']
  >

  protected readonly sleptLeafHandles = new SleptLeafHandles({
    identity: this.terminalIdentity,
    runtimeId: this.runtimeId,
    statusRowsOf: (paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? [],
    sleepRecordOf: (paneKey) => this.sleepingMailRecord(paneKey),
    savedPaneOf: (paneKey) => this.sleptAgents.savedPaneOf(paneKey),
    latestDispatchOf: (paneKey) => this._orchestrationDb?.getLatestDispatchForTerminal('', paneKey),
    adoptFirstPty: (leafKey, ptyId, generation) =>
      this.adoptFirstPtyForLeafHandle(leafKey, ptyId, generation),
    lineCursors: {
      continueHandle: (handle, ptyId) => this.continueHandleLineCursors(handle, ptyId),
      continueSavedPane: (ptyId, tabId, leafId) =>
        this.continueSavedPaneLineCursors(ptyId, tabId, leafId)
    }
  })

  // Allocate before spawn so ORCA_TERMINAL_HANDLE lets agents self-identify; lazy RPC allocation reuses it.
  preAllocateHandleForPty(ptyId: string): string {
    const existing = this.handleByPtyId.get(ptyId)
    if (existing) {
      return existing
    }
    const handle = this.createPreAllocatedTerminalHandle()
    this.setPtyHandle(ptyId, handle)
    return handle
  }

  /** A spawn into a pane takes the handle an Agent-slept pane already answers to, else a new one. */
  protected handleForPaneSpawn(paneKey: string): string {
    return this.sleptAgents.handleForSpawn(paneKey) ?? this.createPreAllocatedTerminalHandle()
  }

  createPreAllocatedTerminalHandle(): string {
    return `term_${randomUUID()}`
  }

  protected rememberPtyHandleReplacementFence(
    ptyId: string,
    incarnationId: PtyIncarnationId,
    staleHandles: Iterable<string>,
    pendingRegistration: boolean
  ): void {
    const previous = this.pendingPtyHandleReplacementFences.get(ptyId)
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
    this.pendingPtyHandleReplacementFences.set(ptyId, {
      incarnationId,
      staleHandles: merged,
      pendingRegistration
    })
  }

  registerPreAllocatedHandleForPty(ptyId: string, handle: string): void {
    this.sleptAgents.releaseStoppedName(ptyId, handle)
    if (this.pendingPtyHandleReplacementFences.get(ptyId)?.staleHandles.has(handle)) {
      // The provider can replay the old env handle after announcing a new
      // incarnation. Never let that predecessor alias be reintroduced.
      return
    }
    const retained = this.handleByPtyIncarnation.get(ptyId)
    if (retained?.handle === handle) {
      this.terminalIdentity.removeIncarnation(ptyId)
    } else {
      this.invalidatePtyIncarnationHandle(ptyId)
    }
    this.setPtyHandle(ptyId, handle)
    for (const leaf of this.getLeavesForPty(ptyId)) {
      this.adoptPreAllocatedHandle(leaf)
    }
  }

  protected setPtyHandle(ptyId: string, handle: string): void {
    if (this.handleByPtyId.get(ptyId) !== handle) {
      this.continueHandleLineCursors(handle, ptyId)
      this.terminalIdentity.bindPty(ptyId, handle)
      this.wakeMailForNewPtyHandle(ptyId)
    }
  }

  /** A process taking over a handle a stopped process held (a slept agent's resume) continues its
   *  line cursors, so a cursor issued before the takeover still reads everything the new one prints. */
  protected continueHandleLineCursors(handle: string, ptyId: string): void {
    const record = this.handles.get(handle)
    const next = this.ptysById.get(ptyId)
    const stopped = record?.ptyId ? this.ptysById.get(record.ptyId) : undefined
    if (
      !record?.ptyId ||
      record.ptyId === ptyId ||
      !next ||
      next.linesContinuedFrom === record.ptyId ||
      stopped?.connected
    ) {
      return
    }
    const leaf = this.leaves.get(this.getLeafKey(record.tabId, record.leafId))
    next.tailLinesTotal += sleptCursorCount(stopped, leaf)
    next.linesContinuedFrom = record.ptyId
  }

  /** A pane's first terminal continues the line count its saved output was read under, so a cursor
   *  issued before the start still reads everything the terminal prints. Returns that count. */
  continueSavedPaneLineCursors(ptyId: string, tabId: string, leafId: string): number {
    const leaf = this.leaves.get(this.getLeafKey(tabId, leafId))
    const pty = this.ptysById.get(ptyId)
    const linesTotal = Math.max(
      pty?.tailLinesTotal ?? 0,
      leaf?.ptyId === null ? leaf.tailLinesTotal : 0
    )
    if (pty) {
      pty.tailLinesTotal = linesTotal
    }
    return linesTotal
  }

  /** Mail waits for a PTY's handle, so every new one is that PTY's delivery edge. */
  protected wakeMailForNewPtyHandle(ptyId: string): void {
    // Deferred so issuance inside a read (a terminal list) never types mid-read.
    queueMicrotask(() => this.deliverPendingMessagesForPty(ptyId))
  }

  protected adoptControllerTerminalHandle(
    ptyId: string,
    handle: string | undefined,
    incarnationId?: string,
    options: { exactRestoredSurface?: boolean } = {}
  ): void {
    const trimmed = handle?.trim()
    if (!trimmed || !trimmed.startsWith('term_')) {
      return
    }
    const pty = this.ptysById.get(ptyId)
    const changedIncarnation = Boolean(
      incarnationId && pty?.incarnationId && incarnationId !== pty.incarnationId
    )
    if (changedIncarnation) {
      const priorHandle = this.handleByPtyId.get(ptyId)
      this.invalidateAllHandlesForPty(ptyId)
      // Reusing an exported handle would make stale client metadata name the replacement process.
      if (priorHandle === trimmed) {
        return
      }
    }
    if (
      this.isTerminalHandleAdoptionBlocked(ptyId, trimmed) &&
      (!options.exactRestoredSurface ||
        !this.replaceSyntheticTerminalHandlesForRestoredPty(ptyId, trimmed) ||
        this.isTerminalHandleAdoptionBlocked(ptyId, trimmed))
    ) {
      return
    }
    // After runtime restart, surviving PTYs still carry their original exported handle.
    this.registerPreAllocatedHandleForPty(ptyId, trimmed)
  }

  protected getTerminalHandlesForPtyId(ptyId: string): string[] {
    const handles = new Set(this.getExistingTerminalHandlesForPtyId(ptyId))
    for (const handle of this.getLeavesForPty(ptyId)
      .filter((candidate) => candidate.connected)
      .map((leaf) => this.issueHandle(leaf))) {
      handles.add(handle)
    }
    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    if (!pty) {
      throw Object.assign(new Error('terminal_worktree_sleep_handle_unavailable'), { ptyId })
    }
    if (handles.size === 0) {
      handles.add(this.issuePtyHandle(pty))
    }
    return [...handles].sort()
  }

  protected getExistingTerminalHandlesForPtyId(ptyId: string): string[] {
    const leaves = this.getLeavesForPty(ptyId)
    const handles = new Set(
      leaves
        .map((leaf) => this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId)))
        .filter((handle): handle is string => handle !== undefined)
    )
    const runtimeHandle = this.handleByPtyId.get(ptyId)
    if (runtimeHandle) {
      handles.add(runtimeHandle)
    }
    // A paneless alias names the process for exit waits only, not as one of its control handles.
    const incarnationHandle =
      leaves.length > 0 ? this.handleByPtyIncarnation.get(ptyId)?.handle : undefined
    if (incarnationHandle) {
      handles.add(incarnationHandle)
    }
    return [...handles].sort()
  }
}
