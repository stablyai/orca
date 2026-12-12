import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalSummary } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  RuntimeTerminalListing,
  RuntimeTerminalPaneState
} from '../../../../shared/terminal/runtime/runtime-terminal-wake-contracts'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PtyControllerInventory } from '../lifecycle/runtime-pty-controller-contract'
import type { ResolvedWorktreeSnapshot } from '../../workspaces/catalog/runtime-resolved-worktree-cache'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { buildRuntimeTerminalVisualLayouts } from '../layout/runtime-terminal-visual-layout'
import {
  includeTargetResolvedWorktree,
  type ResolvedWorktree
} from '../../workspaces/catalog/runtime-worktree-path-identity'

type RuntimeTerminalListDependencies = {
  getGraphEpoch(): number | null
  assertGraphEpoch(epoch: number): void
  getExplicitWorktreeId(selector: string): string | null
  getResolvedCache(): (ResolvedWorktreeSnapshot & { expiresAt: number }) | null
  buildWorktreeFromId(worktreeId: string): ResolvedWorktree | null
  resolveWorktree(selector: string): Promise<ResolvedWorktree>
  listKnownWorktrees(worktreeId: string, target: ResolvedWorktree | null): ResolvedWorktree[]
  getWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  refreshPtys(
    worktrees: ResolvedWorktree[],
    targetWorktreeId: string | null
  ): Promise<PtyControllerInventory | null>
  getPtys(): Iterable<RuntimePtyWorktreeRecord>
  getLeaves(): Iterable<RuntimeLeafRecord>
  buildLeafSummary(
    leaf: RuntimeLeafRecord,
    worktrees: Map<string, ResolvedWorktree>,
    provenLivePtyIds: ReadonlySet<string> | null
  ): RuntimeTerminalSummary
  buildPtySummary(
    pty: RuntimePtyWorktreeRecord,
    worktrees: Map<string, ResolvedWorktree>
  ): RuntimeTerminalSummary
  alternateScreenGridPreview(ptyId: string | null, preview: string): string
  getSnapshots(): ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  getTabTitle(tabId: string): string | null
  getTopologyRevision(worktreeId: string): number
  buildHostScope(
    targetWorktreeId: string | null,
    terminals: readonly RuntimeTerminalSummary[],
    worktrees: Iterable<ResolvedWorktree>,
    queriedHostIds: ReadonlySet<ExecutionHostId>
  ): { hostIds: ExecutionHostId[]; omittedHostIds: ExecutionHostId[] }
  /** Layout-owner builds: main lists every saved pane of the workspace, a live terminal or not. */
  listsEveryPane?: (worktreeId: string) => boolean
  /** Agent Sleep stopped this pane's process; it is listed as the idle agent it stands for. */
  isSleptAgentLeaf: (leaf: RuntimeLeafRecord) => boolean
  /** Slept agents whose tab the window hasn't mounted, listed under the handle their record saved. */
  unmountedSleptAgents: (
    worktreeId?: string,
    handles?: readonly string[]
  ) => Iterable<RuntimeLeafRecord>
}

/** For lists that show or wake saved panes: those the tab lists show with no process behind them
 *  (as after a restart), and the agent conversation each pane resumes when it starts. */
export type SavedPaneReads = {
  list: (worktreeId: string | null) => Promise<RuntimeLeafRecord[]>
  resumeSession: (leaf: RuntimeLeafRecord) => { agent: string; id: string } | null
}

export class RuntimeTerminalList {
  constructor(private readonly deps: RuntimeTerminalListDependencies) {}

  async list(
    worktreeSelector: string | undefined,
    limit: number,
    opts: {
      handles?: readonly string[]
      requireFreshPtyLiveness?: boolean
      includeVisualLayouts?: boolean
      /** Whether the caller lists the terminals filed under a workspace: the host's own by default; a
       *  teammate's own in their agent's Home, for them. */
      takes?: (filedIn: string) => boolean
      alternateScreenGridPreviews?: boolean
      savedPanes?: SavedPaneReads
    }
  ): Promise<RuntimeTerminalListing> {
    const takes = opts.takes ?? ((filedIn: string) => windowOwns(filedIn))
    const inTarget = (filedIn: string, targetId: string | null) =>
      takes(filedIn) && (!targetId || physicalWorkspaceOf(filedIn) === targetId)
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    const graphEpoch = this.deps.getGraphEpoch()
    const explicitId = worktreeSelector ? this.deps.getExplicitWorktreeId(worktreeSelector) : null
    const initialCache = this.deps.getResolvedCache()
    const cachedWorktrees =
      initialCache?.expiresAt && initialCache.expiresAt > Date.now() ? initialCache.worktrees : null
    const cachedTarget =
      explicitId && cachedWorktrees
        ? (cachedWorktrees.find((worktree) => worktree.id === explicitId) ?? null)
        : null
    const parsedTarget =
      explicitId && !cachedTarget ? this.deps.buildWorktreeFromId(explicitId) : null
    const target =
      worktreeSelector && !explicitId
        ? await this.deps.resolveWorktree(worktreeSelector)
        : (cachedTarget ?? parsedTarget)
    const targetId = explicitId ?? target?.id ?? null
    const classificationCache = this.deps.getResolvedCache()
    const classificationWorktrees =
      targetId && classificationCache && classificationCache.expiresAt > Date.now()
        ? includeTargetResolvedWorktree(classificationCache.worktrees, target)
        : targetId && explicitId
          ? this.deps.listKnownWorktrees(targetId, target)
          : null
    const worktreesById =
      targetId && target
        ? new Map([[target.id, target]])
        : targetId
          ? new Map<string, ResolvedWorktree>()
          : await this.deps.getWorktreeMap()
    if (graphEpoch !== null) {
      this.deps.assertGraphEpoch(graphEpoch)
    }
    const resolvedWorktrees =
      targetId && classificationWorktrees
        ? classificationWorktrees
        : targetId && target
          ? [target]
          : targetId
            ? []
            : [...worktreesById.values()]
    const inventory = await this.deps.refreshPtys(resolvedWorktrees, targetId)
    const refreshedPtyIds = inventory ? new Set(inventory.livePtyIds) : null
    if (opts.requireFreshPtyLiveness && !refreshedPtyIds) {
      throw new Error('terminal_liveness_unavailable')
    }
    const provenLivePtyIds = inventory?.allLivePtyIds ?? null
    const ptys = [...this.deps.getPtys()]
    const liveWorktreeIds = new Set(
      ptys.filter((pty) => pty.connected).map((pty) => pty.worktreeId)
    )
    const terminals: RuntimeTerminalSummary[] = []
    const leafPtyIds = new Set<string>()
    const listedPanes = new Set<string>()
    const states = new Map<RuntimeTerminalSummary, RuntimeTerminalPaneState>()
    const resumes = new Map<RuntimeTerminalSummary, { agent: string; id: string }>()
    const pushLeaf = (leaf: RuntimeLeafRecord, state: RuntimeTerminalPaneState | null): void => {
      const built = this.deps.buildLeafSummary(leaf, worktreesById, provenLivePtyIds)
      // A pane no window mounted has no tab record to title it; its saved tab's title stands in.
      const summary = built.title || !leaf.title ? built : { ...built, title: leaf.title }
      listedPanes.add(`${leaf.tabId}:${leaf.leafId}`)
      states.set(summary, state ?? leafState(summary))
      const resume = opts.savedPanes?.resumeSession(leaf)
      if (resume) {
        resumes.set(summary, resume)
      }
      terminals.push(summary)
    }
    if (graphEpoch !== null) {
      for (const leaf of this.deps.getLeaves()) {
        if (!inTarget(leaf.worktreeId, targetId)) {
          continue
        }
        if (opts.requireFreshPtyLiveness && (!leaf.ptyId || !refreshedPtyIds?.has(leaf.ptyId))) {
          continue
        }
        if (
          !leaf.ptyId &&
          liveWorktreeIds.has(leaf.worktreeId) &&
          !(ORCA_LAYOUT_OWNER_IS_MAIN && this.deps.listsEveryPane?.(leaf.worktreeId)) &&
          !this.deps.isSleptAgentLeaf(leaf)
        ) {
          continue
        }
        if (leaf.ptyId) {
          leafPtyIds.add(leaf.ptyId)
        }
        pushLeaf(leaf, this.deps.isSleptAgentLeaf(leaf) ? 'sleeping' : null)
      }
      if (!opts.requireFreshPtyLiveness) {
        for (const leaf of this.deps.unmountedSleptAgents(targetId ?? undefined, opts.handles)) {
          if (inTarget(leaf.worktreeId, targetId)) {
            pushLeaf(leaf, 'sleeping')
          }
        }
      }
    }
    for (const pty of ptys) {
      if (!pty.connected || leafPtyIds.has(pty.ptyId)) {
        continue
      }
      if (opts.requireFreshPtyLiveness && !refreshedPtyIds?.has(pty.ptyId)) {
        continue
      }
      if (!inTarget(pty.worktreeId, targetId)) {
        continue
      }
      const summary = this.deps.buildPtySummary(pty, worktreesById)
      listedPanes.add(`${summary.tabId}:${summary.leafId}`)
      states.set(summary, summary.connected ? 'live' : 'exited')
      terminals.push(summary)
    }
    // Every tab a client draws, a pane the host restored with no process yet included.
    if (opts.savedPanes && !opts.requireFreshPtyLiveness) {
      for (const leaf of await opts.savedPanes.list(targetId)) {
        if (
          inTarget(leaf.worktreeId, targetId) &&
          !listedPanes.has(`${leaf.tabId}:${leaf.leafId}`)
        ) {
          pushLeaf(leaf, 'not-started')
        }
      }
    }
    const requestedHandles = opts.handles ? new Set(opts.handles) : null
    const matching = requestedHandles
      ? terminals.filter((terminal) => requestedHandles.has(terminal.handle))
      : terminals
    // Grid reads cost per pane, so only the returned rows of a preview-wanting list pay them.
    const returned = matching.slice(0, limit).map((terminal) => {
      const resumeSession = resumes.get(terminal)
      return {
        ...terminal,
        state: states.get(terminal) ?? leafState(terminal),
        ...(resumeSession ? { resumeSession } : {})
      }
    })
    const listed = opts.alternateScreenGridPreviews
      ? returned.map((terminal) => ({
          ...terminal,
          preview: this.deps.alternateScreenGridPreview(terminal.ptyId, terminal.preview)
        }))
      : returned
    const snapshots = this.deps.getSnapshots()
    const visualLayouts =
      opts.includeVisualLayouts === false
        ? []
        : buildRuntimeTerminalVisualLayouts({
            terminals: listed,
            worktreesById,
            snapshots: [...snapshots.values()].filter((snapshot) =>
              inTarget(snapshot.worktree, targetId)
            ),
            getTabTitle: (tabId) => this.deps.getTabTitle(tabId)
          })
    return {
      terminals: listed,
      hostScope: this.deps.buildHostScope(
        targetId,
        matching,
        worktreesById.values(),
        (inventory?.queriedHostIds ?? new Set()) as ReadonlySet<ExecutionHostId>
      ),
      ...(visualLayouts.length > 0 ? { visualLayouts } : {}),
      topologyRevisions: Object.fromEntries(
        [...new Set(matching.map((terminal) => terminal.worktreeId))].map((worktreeId) => [
          worktreeId,
          this.deps.getTopologyRevision(worktreeId)
        ])
      ),
      totalCount: matching.length,
      truncated: matching.length > limit
    }
  }
}

/** A pane's state from its summary: a pane that never had a process has nothing to have exited. */
function leafState(summary: RuntimeTerminalSummary): RuntimeTerminalPaneState {
  if (summary.connected) {
    return 'live'
  }
  return summary.ptyId || summary.exitCause ? 'exited' : 'not-started'
}
