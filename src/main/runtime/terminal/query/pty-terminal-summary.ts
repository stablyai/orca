import {
  TerminalIdentityRawInputs,
  TerminalIdentityReadContext
} from './terminal-identity-read-context'
import { OrcaRuntimeWithMailboxTerminalIdentity } from '../../orchestration/mailbox/routing/mailbox-terminal-identity'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type {
  RuntimeTerminalRead,
  RuntimeTerminalSummary
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import {
  ptyHoldsRecordedSurface,
  type PtySurfaceTopology
} from '../surface/pty-recorded-surface-topology'
import type {
  PtyIncarnationHandleRecord,
  TerminalHandleRecord
} from '../identity/terminal-handle-records'

import { readTerminalTail } from '../output/tail/terminal-tail-read'
import { readTerminalTailPreview } from '../output/tail/terminal-tail-state'
import { structuredWorkerTerminalRefusal } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-terminal-refusal'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isLaunchStarting } from '../launch/launch-evidence'

export abstract class OrcaRuntimeWithBuildPtyTerminalSummary extends OrcaRuntimeWithMailboxTerminalIdentity {
  protected abstract bindPtyIncarnationHandle(
    retained: PtyIncarnationHandleRecord,
    leaf: RuntimeLeafRecord
  ): void

  createTerminalIdentityRawInputs(): TerminalIdentityRawInputs {
    return new TerminalIdentityRawInputs(this.terminalIdentitySources())
  }

  createTerminalIdentityReadContext(
    inputs?: TerminalIdentityRawInputs
  ): TerminalIdentityReadContext {
    return new TerminalIdentityReadContext(this.terminalIdentitySources(), inputs)
  }

  protected ptySurfaceTopology(): PtySurfaceTopology {
    return {
      graphSequence: this.graphSequence,
      ptyIdHoldingPane: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId))?.ptyId
    }
  }

  protected buildPtyTerminalSummary(
    pty: RuntimePtyWorktreeRecord,
    worktreesById: Map<string, ResolvedWorktree>
  ): RuntimeTerminalSummary {
    const worktree = worktreesById.get(pty.worktreeId)

    const recorded = this.paneOfPty(pty)
    const pane = parsePaneKey(recorded.paneKey ?? '')
    const orphaned = !ptyHoldsRecordedSurface(pty.ptyId, recorded, this.ptySurfaceTopology())
    const processTitle = getLatestPtyTitle(this.getPtyDisplayRecord(pty))
    const title = this.getPtyManualTitle(pty, orphaned) ?? processTitle
    const paneTitle =
      orphaned || !recorded.tabId || !pane
        ? null
        : this.getSavedPaneTitle(pty.worktreeId, recorded.tabId, pane.leafId)
    // A live process awaiting its pane binding is not evidence of an orphan.
    if (
      orphaned &&
      (this.pendingPtyRegistrationIncarnations.has(pty.ptyId) ||
        this.terminalMutationLock.hasActiveSpawns(worktreeIdentityKey(pty.worktreeId)))
    ) {
      throw new Error('terminal_surface_ownership_unavailable')
    }
    return {
      handle: this.issuePtyHandle(pty),
      ptyId: pty.ptyId,
      incarnationId: pty.incarnationId,
      orphaned,
      ...(orphaned && pane && pane.tabId === recorded.tabId && recorded.paneKey
        ? { recordedPaneKey: recorded.paneKey }
        : {}),
      worktreeId: pty.worktreeId,
      worktreePath: worktree?.path ?? '',
      branch: worktree?.branch ?? '',
      tabId: orphaned ? `pty:${pty.ptyId}` : recorded.tabId!,
      // SAFETY: A later binding read does not prove the cached pane was present.
      leafId: orphaned ? `pty:${pty.ptyId}` : pane!.leafId,
      title,
      ...(paneTitle ? { paneTitle } : {}),
      connected: pty.connected,
      writable: pty.connected,
      lastOutputAt: pty.lastOutputAt,
      preview: readTerminalTailPreview(pty),
      ...(pty.lastExitCause ? { exitCause: pty.lastExitCause } : {}),
      ...this.terminalExecutionHostField(pty.ptyId, pty.worktreeId),
      ...this.resolvePaneAgentIdentityField(
        pty.launchAgent ?? pty.launchCommandAgent,
        pty.foregroundAgent,
        processTitle,
        recorded.paneKey
      )
    }
  }

  /** The terminal's manual name: its saved tab's, or the rename's while no saved tab holds it. */
  protected getPtyManualTitle(pty: RuntimePtyWorktreeRecord, orphaned: boolean): string | null {
    const tab = orphaned
      ? undefined
      : this.getWorkspaceSessionForWorktree(pty.worktreeId)?.tabsByWorktree[pty.worktreeId]?.find(
          (candidate) => candidate.id === this.paneOfPty(pty).tabId
        )
    return tab ? tab.customTitle?.trim() || null : (pty.manualTitle ?? null)
  }

  /**
   * The tab's manual name, as `terminal.show` would prefer it, read without yielding so a conditional rename can compare and write at once.
   * `owner` names what holds that name (the tab, or the PTY while no saved tab does), so every handle of one tab shares it.
   */
  protected getTerminalManualTitle(handle: string): { title: string | null; owner: string } {
    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      const recorded = this.paneOfPty(pty.pty)
      const orphaned = !ptyHoldsRecordedSurface(pty.pty.ptyId, recorded, this.ptySurfaceTopology())
      return {
        title: this.getPtyManualTitle(pty.pty, orphaned),
        owner:
          orphaned || !recorded.tabId
            ? `pty:${pty.pty.ptyId}`
            : `tab:${pty.pty.worktreeId}:${recorded.tabId}`
      }
    }
    const { leaf } = this.getLiveLeafForHandle(handle)
    const tab = this.getWorkspaceSessionForWorktree(leaf.worktreeId)?.tabsByWorktree[
      leaf.worktreeId
    ]?.find((candidate) => candidate.id === leaf.tabId)
    return {
      title: tab?.customTitle?.trim() || null,
      owner: `tab:${leaf.worktreeId}:${leaf.tabId}`
    }
  }

  protected getLiveLeafForHandle(handle: string): {
    record: TerminalHandleRecord
    leaf: RuntimeLeafRecord
  } {
    this.assertGraphReady()
    const record = this.handles.get(handle)
    if (!record || record.runtimeId !== this.runtimeId) {
      // Structured workers are live sessions without terminals; read paths answer before this refusal, and stale-handle errors would send callers hunting nonexistent remints.
      throw structuredWorkerTerminalRefusal(handle, this._orchestrationDb)
    }
    if (record.rendererGraphEpoch !== this.rendererGraphEpoch) {
      throw new Error('terminal_handle_stale')
    }

    const leaf = this.leaves.get(this.getLeafKey(record.tabId, record.leafId))
    if (
      !leaf ||
      ((leaf.ptyId !== record.ptyId || leaf.ptyGeneration !== record.ptyGeneration) &&
        !this.isSleptLeafBinding(handle, leaf))
    ) {
      throw new Error('terminal_handle_stale')
    }
    return { record, leaf }
  }

  /** The terminal a handle names: its runtime PTY, the PTY its retained handle was issued for, or the PTY its window pane shows. */
  protected getTerminalPtyForHandle(handle: string): { pty: RuntimePtyWorktreeRecord } {
    const pty =
      this.getLivePtyForHandle(handle)?.pty ??
      this.getRetainedHandlePty(handle) ??
      this.ptysById.get(this.getLiveLeafForHandle(handle).leaf.ptyId ?? '')
    if (!pty) {
      throw new Error('terminal_handle_stale')
    }
    return { pty }
  }

  /** The PTY a runtime or window-pane handle names; a reloading graph is unknown, not gone, so it throws. */
  getTerminalPtyIdForHandle(handle: string): string | null {
    try {
      return this.getTerminalPtyForHandle(handle).pty.ptyId
    } catch (error) {
      if (error instanceof Error && error.message === 'runtime_unavailable') {
        throw error
      }
      return null
    }
  }

  /** Orca's own launch of `agent` in this terminal is still starting (launch-evidence.ts). */
  isTerminalLaunchStarting(handle: string, agent: TuiAgent): boolean {
    try {
      return isLaunchStarting(this.getTerminalPtyForHandle(handle).pty, agent)
    } catch {
      return false
    }
  }

  /** A pane-issued handle outlives the graph (a reload) while its PTY keeps the incarnation it was issued for. */
  protected getRetainedHandlePty(handle: string): RuntimePtyWorktreeRecord | undefined {
    const pty = this.getPaneAliasPty(handle)
    // Once no pane shows it, the alias only answers exit waits (getExitWaitPtyForHandle).
    return pty && this.getLeavesForPty(pty.ptyId).length > 0 ? pty : undefined
  }

  /** An exit wait may name a closed pane's process: the owner's record answers until it is pruned or replaced. */
  protected getExitWaitPtyForHandle(handle: string): { pty: RuntimePtyWorktreeRecord } {
    try {
      return this.getTerminalPtyForHandle(handle)
    } catch (error) {
      const pty = this.getPaneAliasPty(handle)
      if (!pty) {
        throw error
      }
      return { pty }
    }
  }

  private getPaneAliasPty(handle: string): RuntimePtyWorktreeRecord | undefined {
    const ptyId = this.terminalIdentity.firstIncarnationPtyId(handle)
    const retained = ptyId === undefined ? undefined : this.handleByPtyIncarnation.get(ptyId)
    const pty = ptyId ? this.ptysById.get(ptyId) : undefined
    return retained?.incarnationId && pty?.incarnationId === retained.incarnationId
      ? pty
      : undefined
  }

  /** Whether a handle names a terminal, including one a graph reload cleared the record of. */
  protected hasMailboxTerminalHandle(handle: string): boolean {
    const named = this.getLivePtyForHandle(handle)?.pty ?? this.getRetainedHandlePty(handle)
    return this.handles.has(handle) || named !== undefined
  }

  protected getLivePtyForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): {
    record: TerminalHandleRecord
    pty: RuntimePtyWorktreeRecord
  } | null {
    let record = this.handles.get(handle)
    if (!record) {
      const ptyId = context
        ? context.reversePtyIds(handle)[0]
        : this.terminalIdentity.firstReversePtyId(handle)
      const pty = ptyId ? this.ptysById.get(ptyId) : null
      if (pty) {
        // Why: graph reload clears renderer handle records, but runtime-owned PTY handles remain the caller's control identity.
        this.issuePtyHandle(pty, context)
        record = this.handles.get(handle)
      }
    }
    if (
      !record ||
      record.runtimeId !== this.runtimeId ||
      !(record.tabId.startsWith('pty:') || this.mainPaneOwnHandle(handle, record, context))
    ) {
      return null
    }
    if (!record.ptyId) {
      return null
    }
    const pty = this.ptysById.get(record.ptyId)
    if (!pty || pty.ptyId !== record.ptyId) {
      return null
    }
    // Why: renderer adoption can race with CLI reads; keep ptyId → handle populated so summaries don't mint a second handle for the same terminal.
    this.setPtyHandle(record.ptyId, handle)
    context?.changedReverseBinding(record.ptyId)
    return { record, pty }
  }

  /** Main-owned panes adopt the terminal's original handle; own-handle checks fence epochs because replacement incarnations drop that handle. */
  private mainPaneOwnHandle(
    handle: string,
    record: TerminalHandleRecord,
    context?: TerminalIdentityReadContext
  ): boolean {
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      !record.ptyId ||
      !isTerminalLeafId(record.leafId) ||
      !isValidTerminalTabId(record.tabId) ||
      this.handleByPtyId.get(record.ptyId) !== handle
    ) {
      return false
    }
    const pty = this.ptysById.get(record.ptyId)
    return (
      (context && pty ? context.paneOf(pty) : this.paneOfPty(pty)).paneKey ===
      makePaneKey(record.tabId, record.leafId)
    )
  }

  protected assertLiveTerminalHandleTargetsPty(handle: string, expectedPtyId: string): void {
    if (this.getTerminalPtyForHandle(handle).pty.ptyId !== expectedPtyId) {
      throw new Error('terminal_handle_stale')
    }
  }

  protected readPtyTerminal(
    handle: string,
    pty: RuntimePtyWorktreeRecord,
    opts: { cursor?: number; limit?: number } = {}
  ): RuntimeTerminalRead {
    return readTerminalTail({
      handle,
      status: pty.connected ? 'running' : pty.lastExitCode !== null ? 'exited' : 'unknown',
      previewLines: pty.tailBuffer,
      completedLines: pty.tailTranscriptBuffer,
      partialLine: pty.tailPartialLine,
      completedLineCount: pty.tailLinesTotal,
      bufferTruncated: pty.tailTruncated,
      cursor: opts.cursor,
      limit: opts.limit
    })
  }
  getTerminalHandleForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): string | null {
    const parsed = parsePaneKey(paneKey)
    const leaf = parsed ? this.leaves.get(this.getLeafKey(parsed.tabId, parsed.leafId)) : undefined
    if (leaf?.ptyId && leaf.connected) {
      return this.issueHandle(leaf, context)
    }
    const panePty = this.getPtyRecordForPaneKey(paneKey, context)
    if (panePty?.connected) {
      return this.issuePtyHandle(panePty, context)
    }
    // A slept pane keeps its own name: the stopped process's synthetic handle cannot wake it.
    const slept = leaf && !leaf.ptyId ? this.sleptLeafHandle(leaf) : null
    if (slept) {
      return slept
    }
    if (leaf?.ptyId) {
      return this.issueHandle(leaf, context)
    }
    return panePty ? this.issuePtyHandle(panePty, context) : null
  }
}
