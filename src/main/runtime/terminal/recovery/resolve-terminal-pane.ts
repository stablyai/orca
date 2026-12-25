import type { OrcaRuntimeWithCreateTerminal } from '../launch/terminal-create'
import { OrcaRuntimeWithAdoptTerminalOrphansFromInventory } from '../adoption/adopt-terminal-orphans-from-inventory'
import { startedMainTerminalSurfaces } from '../surface/main-terminal-surfaces'
import { RestoredHandlePanes } from '../surface/restored-handle-panes'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalListResult,
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult,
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
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { workspaceSessionListsTerminalTab } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import { TerminalReads } from '../output/terminal-reads'
import { DEFAULT_TERMINAL_LIST_LIMIT } from '../query/terminal-list-limit'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { SavedPaneOutput } from './saved-pane-output'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'

export abstract class OrcaRuntimeWithResolveTerminalPane extends OrcaRuntimeWithAdoptTerminalOrphansFromInventory {
  private readonly terminalReads = new TerminalReads(
    {
      getOrchestrationDb: () => this.getOrchestrationDbIfAvailable?.() ?? null,
      sleptAgentHandle: (handle) => this.sleptAgents.find(handle),
      getLivePtyForHandle: (handle) => this.getLivePtyForHandle(handle),
      getLiveLeafForHandle: (handle) => this.getLiveLeafForHandle(handle),
      assertHandleTargetsPty: (handle, ptyId) =>
        this.assertLiveTerminalHandleTargetsPty(handle, ptyId),
      readPty: (handle, pty, opts) => this.readPtyTerminal(handle, pty, opts)
    },
    this.paintedReads,
    this.terminalScreens,
    new SavedPaneOutput({
      storedPaneBinding: (leaf) => this.storedPaneBinding(leaf),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getStore: () => this.store
    })
  )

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
    const pty = this.sleptAgents.find(handle) ? null : this.getLivePtyForHandle(handle)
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
    const leaf = this.sleptAgents.unmountedLeaf(handle) ?? this.getLiveLeafForHandle(handle).leaf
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

  readTerminal(
    handle: string,
    opts: { cursor?: number; limit?: number; screen?: boolean } = {},
    providerSnapshot: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalRead> {
    return this.terminalReads.read(handle, opts, providerSnapshot)
  }

  async listTerminals(
    worktreeSelector?: string,
    limit = DEFAULT_TERMINAL_LIST_LIMIT,
    opts: {
      handles?: readonly string[]
      requireFreshPtyLiveness?: boolean
      includeVisualLayouts?: boolean
      takes?: (filedIn: string) => boolean
      alternateScreenGridPreviews?: boolean
    } = {}
  ): Promise<RuntimeTerminalListResult> {
    return this.terminalList.list(worktreeSelector, limit, opts)
  }

  protected getTerminalTopologyRevision(worktreeId: string): number {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    return (
      this.getWorkspaceSessionForWorktree(worktreeId)?.terminalTopologyRevisionByRepoId?.[repoId] ??
      this.terminalTopologyRevisionByRepoId.get(repoId) ??
      0
    )
  }

  async adoptTerminalOrphans(
    request: RuntimeTerminalOrphanAdoptionRequest
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    if (request.claims.length === 0) {
      throw new Error('terminal_orphan_claims_required')
    }
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(request.worktree)
    return this.runWorktreeTerminalMutation(workspace.id, async () => {
      const resolvedWorkspace = workspace.folderWorkspace
        ? this.folderWorkspaceToResolvedWorktree(workspace.folderWorkspace)
        : await this.resolveGitWorktreeSelector(`id:${workspace.id}`)
      const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
        [resolvedWorkspace],
        workspace.id,
        undefined,
        workspace.connectionId ?? null
      )
      if (!inventory) {
        throw new Error('terminal_liveness_unavailable')
      }
      return this.adoptTerminalOrphansFromInventoryUnderMutation(
        request,
        workspace,
        inventory,
        'client'
      )
    })
  }
}
