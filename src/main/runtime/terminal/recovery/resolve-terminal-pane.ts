import type { AskingAgentIdentity } from '../../orchestration/terminal-authority/asking-agent-confirmation'
import type { OrcaRuntimeWithCreateTerminal } from '../launch/terminal-create'
import { OrcaRuntimeWithAdoptTerminalOrphansFromInventory } from '../adoption/adopt-terminal-orphans-from-inventory'
import { startedMainTerminalSurfaces } from '../surface/main-terminal-surfaces'
import { RestoredHandlePanes } from '../surface/restored-handle-panes'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalRead,
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow,
  RuntimeTerminalSummary
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeProviderSnapshotReadOptions } from '../output/provider-snapshot-read-options'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  buildVisibleSnapshotReadFallback,
  labelTerminalReadSource,
  readTerminalTail
} from '../output/tail/terminal-tail-read'
import {
  applyRestoredTerminalTailSeedToTargets,
  buildRestoredTerminalTailSeed,
  restoredTerminalTailSeedAllowed,
  type RestoredTerminalTailSeed
} from '../output/tail/terminal-tail-restore-seed'
import { savedLeafScrollback } from '../../session-lifecycle/projection/saved-leaf-scrollback'
import { loadTerminalHistoryTail } from '../../construction/lazy-runtime-terminal-io'
import { restoredPaneStartPlan } from './restored-pane-start'
import { readSleptAgentTerminal } from './slept-agent-terminal-read'
import { getTerminalState } from '../wait/terminal-wait-results'
import { readStructuredWorkerTerminal } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-terminal-read'
import { workspaceSessionListsTerminalTab } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'

export abstract class OrcaRuntimeWithResolveTerminalPane extends OrcaRuntimeWithAdoptTerminalOrphansFromInventory {
  private readonly savedPaneTailLoads = new InFlightPromiseDedupe<RestoredTerminalTailSeed | null>()

  protected readonly restoredHandlePanes = new RestoredHandlePanes({
    wakeSleptAgentHandle: (handle, bounds) => this.wakeSleptAgentHandle(handle, bounds),
    ensurePaneStarted: (pane) => this.ensureRestoredPaneStarted(pane),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    issuePtyHandle: (pty) => this.issuePtyHandle(pty),
    hasLivePty: (handle) => Boolean(this.getLivePtyForHandle(handle)),
    getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle).leaf,
    mainShowsWorkspace: (worktreeId) =>
      startedMainTerminalSurfaces(this)?.ownsWorkspace(worktreeId) ?? false,
    isHeldByRemoval: ({ worktreeId, tabId, leafId }) =>
      this.isRemovingTabWorkspace(worktreeId, tabId) &&
      !this.paneStarter().hasLiveOrPendingStart(worktreeId, makePaneKey(tabId, leafId))
  })

  /** Resume an Agent-slept pane in place; null when the handle names no slept agent. */
  abstract wakeSleptAgentHandle(
    handle: string,
    bounds: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<string> | null

  abstract getTerminalInteractiveWait(
    handle: string
  ): Promise<RuntimeTerminalInteractiveWait | null | undefined>

  protected abstract assertLiveTerminalHandleTargetsPty(handle: string, expectedPtyId: string): void
  abstract createTerminal(
    ...args: Parameters<OrcaRuntimeWithCreateTerminal['createTerminal']>
  ): ReturnType<OrcaRuntimeWithCreateTerminal['createTerminal']>

  abstract getTerminalHandleForPaneKey(paneKey: string): string | null

  /** The terminal of the agent `identity` proved, if that agent still runs in `paneKey`. */
  confirmOrchestrationCompatibilityAgent(
    paneKey: string,
    identity: AskingAgentIdentity
  ): string | null {
    return this.orchestrationCallerVerifier.confirmAgent(paneKey, identity, (pane) =>
      this.getTerminalHandleForPaneKey(pane)
    )
  }
  abstract getPtyExecutionHostMetadata(
    ptyId: string | null
  ): Pick<RuntimeTerminalCreate, 'executionHostId' | 'hostPlatform' | 'incarnationId'>
  protected abstract getPaneKeyForTerminalHandle(handle: string): string | null
  protected abstract getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  protected abstract buildPtyTerminalSummary(
    pty: RuntimePtyWorktreeRecord,
    worktreesById: Map<string, ResolvedWorktree>
  ): RuntimeTerminalSummary
  protected abstract getLiveLeafForHandle(handle: string): {
    record: TerminalHandleRecord
    leaf: RuntimeLeafRecord
  }
  protected abstract buildTerminalSummary(
    leaf: RuntimeLeafRecord,
    worktreesById: Map<string, ResolvedWorktree>,
    provenLivePtyIds?: ReadonlySet<string> | null
  ): RuntimeTerminalSummary
  protected abstract readPtyTerminal(
    handle: string,
    pty: RuntimePtyWorktreeRecord,
    opts?: { cursor?: number; limit?: number }
  ): RuntimeTerminalRead

  resolveTerminalPane(paneKey: string, expectedWorktreeId?: string): RuntimeTerminalResolvePane {
    // Why: the renderer context menu only knows the stable pane key; main owns
    // the runtime terminal handle that agents and CLI commands can address.
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    if (!handle) {
      throw new Error('terminal_not_found')
    }
    const record = this.handles.get(handle)
    const parsed = parsePaneKey(paneKey)
    const leaf = parsed ? this.leaves.get(this.getLeafKey(parsed.tabId, parsed.leafId)) : null
    const pty = this.getPtyRecordForPaneKey(paneKey)
    const candidateWorktreeIds = [leaf?.worktreeId, pty?.worktreeId].filter(
      (worktreeId): worktreeId is string => Boolean(worktreeId)
    )
    const worktreeId = candidateWorktreeIds[0] ?? null
    // A caller names the pane's own workspace or the one it runs in; a teammate's own is filed under their key.
    if (
      (candidateWorktreeIds.length > 1 && new Set(candidateWorktreeIds).size > 1) ||
      (expectedWorktreeId &&
        candidateWorktreeIds.some(
          (id) => id !== expectedWorktreeId && physicalWorkspaceOf(id) !== expectedWorktreeId
        )) ||
      (expectedWorktreeId && candidateWorktreeIds.length === 0)
    ) {
      // Why: pane coordinates restored by a paired client must not cross workspace ownership.
      throw new Error('terminal_not_found')
    }
    if (parsed && !leaf && pty && !pty.connected && worktreeId) {
      // An exited PTY outlives its tab; once the host closed that tab the pane is gone, and a client
      // must not read the leftover record as a pane the host still owns (#9194).
      const session = this.getWorkspaceSessionForWorktree(worktreeId)
      if (
        session?.tabsByWorktree[worktreeId] &&
        !workspaceSessionListsTerminalTab(session, worktreeId, parsed.tabId)
      ) {
        throw new Error('terminal_not_found')
      }
    }
    return {
      handle,
      tabId: parsed?.tabId ?? record?.tabId ?? '',
      leafId: parsed?.leafId ?? record?.leafId ?? '',
      ptyId: record?.ptyId ?? null,
      connected: pty?.connected === true,
      ...(worktreeId ? { worktreeId: physicalWorkspaceOf(worktreeId) } : {}),
      ...this.getPtyExecutionHostMetadata(record?.ptyId ?? pty?.ptyId ?? null)
    }
  }

  getTerminalWorktreeIdForPaneKey(paneKey: string): string | null {
    const parsed = parsePaneKey(paneKey)
    const leaf = parsed ? this.leaves.get(this.getLeafKey(parsed.tabId, parsed.leafId)) : null
    return leaf?.worktreeId ?? this.getPtyRecordForPaneKey(paneKey)?.worktreeId ?? null
  }

  async showTerminal(handle: string): Promise<RuntimeTerminalShow> {
    // A slept agent shows as the idle agent in its pane, not as its stopped process.
    const pty = this.sleptAgentHandle(handle) ? null : this.getLivePtyForHandle(handle)
    if (pty) {
      const worktreesById = await this.getResolvedWorktreeMap()
      const summary = this.buildPtyTerminalSummary(pty.pty, worktreesById)
      const preview = await this.paintedReads.preview(pty.pty.ptyId, summary.preview)
      this.assertLiveTerminalHandleTargetsPty(handle, pty.pty.ptyId)
      const agentWait = await this.getTerminalInteractiveWait(handle)
      const recorded = this.paneOfPty(pty.pty)
      return {
        ...summary,
        preview,
        tabId: recorded.tabId ?? pty.record.tabId,
        leafId: parsePaneKey(recorded.paneKey ?? '')?.leafId ?? pty.record.leafId,
        paneRuntimeId: -1,
        ptyId: pty.pty.ptyId,
        rendererGraphEpoch: this.rendererGraphEpoch,
        ...(agentWait !== undefined ? { agentWait } : {})
      }
    }
    const graphEpoch = this.captureReadyGraphEpoch()
    const worktreesById = await this.getResolvedWorktreeMap()
    this.assertStableReadyGraph(graphEpoch)
    const leaf = this.unmountedSleptAgentLeaf(handle) ?? this.getLiveLeafForHandle(handle).leaf
    const summary = this.buildTerminalSummary(leaf, worktreesById)
    const preview = leaf.ptyId
      ? await this.paintedReads.preview(leaf.ptyId, summary.preview)
      : summary.preview
    this.assertStableReadyGraph(graphEpoch)
    if (leaf.ptyId) {
      this.assertLiveTerminalHandleTargetsPty(handle, leaf.ptyId)
    }
    const agentWait = await this.getTerminalInteractiveWait(handle)
    return {
      ...summary,
      preview,
      paneRuntimeId: leaf.paneRuntimeId,
      ptyId: leaf.ptyId,
      rendererGraphEpoch: this.rendererGraphEpoch,
      ...(agentWait !== undefined ? { agentWait } : {})
    }
  }

  async readTerminal(
    handle: string,
    opts: { cursor?: number; limit?: number; screen?: boolean } = {},
    providerSnapshot: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalRead> {
    // Structured workers have no PTY/leaf; read their journal before PTY lookup can falsely call the handle stale.
    const structured = await readStructuredWorkerTerminal({
      handle,
      db: this.getOrchestrationDbIfAvailable?.() ?? null,
      ...(opts.cursor === undefined ? {} : { cursor: opts.cursor }),
      ...(opts.limit === undefined ? {} : { limit: opts.limit })
    })
    if (structured) {
      // `screen` asks for a rendered grid; there is none, and the journal is the whole record.
      return { ...structured, source: opts.screen ? 'screen-unavailable' : 'stream' }
    }
    // A slept agent reads as idle, without waking.
    const slept = this.sleptAgentHandle(handle)
    if (slept) {
      return readSleptAgentTerminal(handle, slept, opts, (pty) =>
        this.readPtyTerminal(handle, pty, opts)
      )
    }
    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      const read = this.readPtyTerminal(handle, pty.pty, opts)
      const visibleRead = opts.screen
        ? await this.readRenderedScreen(pty.pty.ptyId, read, opts)
        : await this.paintedReads.withFallback(pty.pty.ptyId, read, opts, providerSnapshot)
      this.assertLiveTerminalHandleTargetsPty(handle, pty.pty.ptyId)
      return labelTerminalReadSource(visibleRead)
    }

    let { leaf } = this.getLiveLeafForHandle(handle)
    // Reading a saved pane with no terminal must not start its agent (#79154).
    if (!leaf.ptyId && restoredTerminalTailSeedAllowed(leaf)) {
      const unstarted = leaf
      const saved = await this.savedPaneTailLoads.run(
        this.getLeafKey(leaf.tabId, leaf.leafId),
        () => this.savedPaneTail(unstarted)
      )
      // The pane can start or be republished while its saved output loads.
      leaf = this.getLiveLeafForHandle(handle).leaf
      if (saved && !leaf.ptyId) {
        applyRestoredTerminalTailSeedToTargets(null, [leaf], saved)
      }
    }
    const read = readTerminalTail({
      handle,
      status: getTerminalState(leaf),
      previewLines: leaf.tailBuffer,
      completedLines: leaf.tailTranscriptBuffer,
      partialLine: leaf.tailPartialLine,
      completedLineCount: leaf.tailLinesTotal,
      bufferTruncated: leaf.tailTruncated,
      cursor: opts.cursor,
      limit: opts.limit
    })
    if (!leaf.ptyId) {
      return { ...read, source: opts.screen ? 'screen-unavailable' : 'stream' }
    }
    const visibleRead = opts.screen
      ? await this.readRenderedScreen(leaf.ptyId, read, opts)
      : await this.paintedReads.withFallback(leaf.ptyId, read, opts, providerSnapshot)
    this.assertLiveTerminalHandleTargetsPty(handle, leaf.ptyId)
    return labelTerminalReadSource(visibleRead)
  }

  /** The output saved for a pane with no terminal. */
  private async savedPaneTail(leaf: RuntimeLeafRecord): Promise<RestoredTerminalTailSeed | null> {
    const { sessionId } = restoredPaneStartPlan(leaf, this.storedPaneBinding(leaf))
    const history = sessionId ? await loadTerminalHistoryTail(sessionId) : null
    if (history) {
      return history
    }
    // An SSH terminal's output is saved with its layout, not in this host's history.
    const { inline, ref } = savedLeafScrollback(
      this.getWorkspaceSessionForWorktree(leaf.worktreeId),
      leaf.tabId,
      leaf.leafId
    )
    const scrollback =
      inline ?? (ref && (await this.store?.readTerminalScrollbackSnapshotAsync?.(ref)))
    return scrollback ? buildRestoredTerminalTailSeed(scrollback) : null
  }

  protected async readRenderedScreen(
    ptyId: string,
    read: RuntimeTerminalRead,
    opts: { limit?: number } = {}
  ): Promise<RuntimeTerminalRead> {
    const visibleState = await this.terminalScreens.readVisible(ptyId)
    const projection =
      visibleState ??
      (await this.paintedReads.readProviderTail(ptyId, opts.limit, { visibleScreenOnly: true }))
    if (projection.lines.length === 0) {
      return { ...read, source: 'screen-unavailable' }
    }
    return buildVisibleSnapshotReadFallback(
      read,
      projection.lines,
      opts.limit,
      projection.draft,
      projection.tailRows
    )
  }
}
