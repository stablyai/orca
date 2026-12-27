import { isHostListAgentPane } from '../../runtime/terminal/records/pty-audience'
import { resolveAgentStatusWorktreeId } from '../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentPhaseTransition,
  hookRowAgentPhase,
  hookRowTransition,
  nextAgentPhase,
  titleAgentPhase,
  type AgentPhase,
  type AgentTransition
} from '../../../shared/agent-status/lifecycle/agent-transitions'
import type { TerminalSideEffectBatch } from '../../../shared/terminal/output/terminal-side-effect-facts'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { AgentHookServer } from '../server/agent-hook-server'

export type AgentTransitionStore = Pick<
  AgentHookServer,
  'getStatusSnapshot' | 'getStatusSnapshotForPane' | 'subscribeStatusRowMutations'
> & {
  subscribeStatusFreshness?: AgentHookServer['subscribeStatusFreshness']
}

export type AgentPaneWorkspace = { worktreeId: string; sshHostId: ExecutionHostId | null }

export type AgentPaneChange =
  /** Existing status seeds observation without reporting a new transition. */
  | {
      kind: 'seeded'
      paneKey: string
      workspace: AgentPaneWorkspace
      phase: AgentPhase
      at: number
      /** An initial idle title may follow no turn at all. */
      fromTitle?: true
    }
  /** Emitted for every non-seeded hook observation, even without a phase change. */
  | {
      kind: 'observed'
      heldFailure?: true
      paneKey: string
      workspace: AgentPaneWorkspace | null
      /** A live turn boundary arrived without changing the idle phase. */
      idleBoundary?: AgentStatusIpcPayload
      phase: AgentPhase
      at: number
    }
  | {
      kind: 'moved'
      paneKey: string
      workspace: AgentPaneWorkspace
      from: AgentPhase
      to: AgentPhase
      at: number
      transition: AgentTransition | null
    }

type Listener = (change: AgentPaneChange, row?: AgentStatusIpcPayload | null) => void
type TrackedPane = { workspace: AgentPaneWorkspace; phase: AgentPhase }
type TitlePane = { ptyId: string; releaseExit: () => void }

export function agentPaneWorkspace(
  worktreeId: string,
  connectionId: string | null | undefined
): AgentPaneWorkspace {
  const hostId = getConnectionExecutionHostId(connectionId)
  return { worktreeId, sshHostId: hostId === LOCAL_EXECUTION_HOST_ID ? null : hostId }
}

export function sameAgentPaneWorkspace(
  a: AgentPaneWorkspace | null | undefined,
  b: AgentPaneWorkspace | null | undefined
): boolean {
  return !!a && !!b && a.worktreeId === b.worktreeId && a.sshHostId === b.sshHostId
}

/** Track one phase per pane, preferring hook rows over hookless-agent titles. */
export class AgentTransitionDetector {
  private readonly panes = new Map<string, TrackedPane>()
  // The first title for each PTY seeds state rather than reporting a transition.
  private readonly titlePanes = new Map<string, TitlePane>()
  /** In subscription order; `true` for a host-lists-only listener. */
  private readonly listeners = new Map<Listener, boolean>()
  private readonly freshnessListeners = new Set<(paneKey: string) => void>()
  private store: AgentTransitionStore | null = null
  isOwnerWorkPane?: (paneKey: string, worktreeId: string | null | undefined) => boolean

  constructor(
    private readonly deps: {
      resolveTabWorktreeId: (tabId: string) => string | undefined
      subscribeToPtyExit: (ptyId: string, listener: () => void) => () => void
      now: () => number
    }
  ) {}

  /** Every pane's changes. Subscribe before attach to receive its initial statuses. */
  subscribe(listener: Listener): () => void {
    return this.listen(listener, false)
  }

  /** The host lists' panes alone: the owner's sidebar and notifications, which a teammate's own
   *  terminal never reaches. */
  subscribeHostLists(listener: Listener): () => void {
    return this.listen(listener, true)
  }

  private listen(listener: Listener, hostListsOnly: boolean): () => void {
    this.listeners.set(listener, hostListsOnly)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Freshness-only hook observations (same waiting row renewed); does not fire phase listeners. */
  subscribeFreshness(listener: (paneKey: string) => void): () => void {
    this.freshnessListeners.add(listener)
    return () => {
      this.freshnessListeners.delete(listener)
    }
  }

  attach(store: AgentTransitionStore): () => void {
    this.store = store
    for (const row of store.getStatusSnapshot()) {
      this.observe(row.paneKey, true)
    }
    const unsubscribe = store.subscribeStatusRowMutations(({ before, after }) => {
      for (const paneKey of new Set([before?.paneKey, after?.paneKey])) {
        if (paneKey) {
          this.observe(paneKey, false, !!before && !!after && before.paneKey !== after.paneKey)
        }
      }
    })
    const unsubscribeFreshness = store.subscribeStatusFreshness?.(({ paneKey }) => {
      for (const listener of this.freshnessListeners) {
        try {
          listener(paneKey)
        } catch (error) {
          console.error('[agent-transitions] freshness listener threw', error)
        }
      }
    })
    return () => {
      unsubscribeFreshness?.()
      unsubscribe()
      this.store = null
    }
  }

  seedRestoredRows(): void {
    for (const row of this.store?.getStatusSnapshot() ?? []) {
      if (!this.panes.has(row.paneKey)) {
        this.observe(row.paneKey, true)
      }
    }
  }

  noteTerminalSideEffects(batch: TerminalSideEffectBatch): void {
    const { worktreeId, paneKey } = batch
    if (!worktreeId || !paneKey) {
      return
    }
    for (const fact of batch.facts) {
      if (fact.kind === 'title' && !this.latestRow(paneKey)) {
        // Timer-cleared titles do not prove turn completion.
        const phase = fact.staleWorkingTitleClear ? 'rest' : titleAgentPhase(fact.rawTitle)
        this.observeTitle(
          batch.ptyId,
          paneKey,
          agentPaneWorkspace(worktreeId, batch.connectionId),
          phase
        )
      }
    }
  }

  private observeTitle(
    ptyId: string,
    paneKey: string,
    workspace: AgentPaneWorkspace,
    phase: AgentPhase
  ): void {
    const known = this.titlePanes.get(paneKey)
    if (known?.ptyId === ptyId) {
      this.advance(paneKey, workspace, phase, this.deps.now(), agentPhaseTransition)
      return
    }
    // A new PTY replaces the pane's previous agent.
    if (known) {
      this.endTitlePane(paneKey)
    }
    let exited = false
    const releaseExit = this.deps.subscribeToPtyExit(ptyId, () => {
      exited = true
      this.endTitlePane(paneKey)
    })
    if (exited) {
      return
    }
    this.titlePanes.set(paneKey, { ptyId, releaseExit })
    const now = this.deps.now()
    // Publish departure before associating the pane with its new workspace.
    this.leaveIfMoved(paneKey, workspace, now)
    this.emit({ kind: 'seeded', paneKey, workspace, phase, at: now, fromTitle: true })
    this.track(paneKey, workspace, phase)
  }

  private endTitlePane(paneKey: string): void {
    this.titlePanes.get(paneKey)?.releaseExit()
    this.titlePanes.delete(paneKey)
    // Preserve hook-owned state after title tracking ends.
    if (!this.latestRow(paneKey)) {
      this.advance(paneKey, null, 'rest', this.deps.now(), () => null)
    }
  }

  private observe(paneKey: string, seed: boolean, paneMoved = false): void {
    const now = this.deps.now()
    const row = this.latestRow(paneKey)
    const worktreeId = row
      ? resolveAgentStatusWorktreeId(row, { get: this.deps.resolveTabWorktreeId })
      : undefined
    const workspace = row && worktreeId ? agentPaneWorkspace(worktreeId, row.connectionId) : null
    const observed = row ? hookRowAgentPhase(row) : 'rest'
    const restored = !!row && (seed || !!row.restoredUnconfirmed || !!row.isReplay)
    if (row && workspace && restored) {
      this.leaveIfMoved(paneKey, workspace, now)
      this.emit(
        { kind: 'seeded', paneKey, workspace, phase: observed, at: row.stateStartedAt },
        row
      )
      this.track(paneKey, workspace, observed)
      return
    }
    const news: AgentPaneChange = { kind: 'observed', paneKey, workspace, phase: observed, at: now }
    if (!paneMoved && observed === 'done' && workspace && row?.observation?.boundary) {
      const prior = this.phaseOf(paneKey)
      news.idleBoundary = nextAgentPhase(prior, observed) === prior ? row : undefined
    }
    if (row?.state === 'working' && row.mainAgent?.failure) {
      news.heldFailure = true
    }
    this.emit(news, row)
    this.advance(
      paneKey,
      workspace,
      observed,
      now,
      (from, to) => (row ? hookRowTransition(from, to, row) : null),
      row
    )
  }

  private advance(
    paneKey: string,
    workspace: AgentPaneWorkspace | null,
    observed: AgentPhase,
    now: number,
    transitionOf: (from: AgentPhase, to: AgentPhase) => AgentTransition | null,
    row?: AgentStatusIpcPayload | null
  ): void {
    this.leaveIfMoved(paneKey, workspace, now)
    if (!workspace) {
      return
    }
    const from = this.panes.get(paneKey)?.phase ?? 'rest'
    const to = nextAgentPhase(from, observed)
    if (to === from) {
      return
    }
    this.track(paneKey, workspace, to)
    const transition = transitionOf(from, to)
    this.emit({ kind: 'moved', paneKey, workspace, from, to, at: now, transition }, row)
  }

  private leaveIfMoved(paneKey: string, workspace: AgentPaneWorkspace | null, now: number): void {
    const previous = this.panes.get(paneKey)
    if (!previous || sameAgentPaneWorkspace(previous.workspace, workspace)) {
      return
    }
    this.panes.delete(paneKey)
    this.emit({
      kind: 'moved',
      paneKey,
      workspace: previous.workspace,
      from: previous.phase,
      to: 'rest',
      at: now,
      transition: null
    })
  }

  private track(paneKey: string, workspace: AgentPaneWorkspace, phase: AgentPhase): void {
    if (phase === 'rest') {
      this.panes.delete(paneKey)
    } else {
      this.panes.set(paneKey, { workspace, phase })
    }
  }

  phaseOf(paneKey: string): AgentPhase {
    return this.panes.get(paneKey)?.phase ?? 'rest'
  }

  /** Use the newest row to match the window's arrival-order projection. */
  latestRow(paneKey: string): AgentStatusIpcPayload | null {
    let latest: AgentStatusIpcPayload | null = null
    for (const row of this.store?.getStatusSnapshotForPane(paneKey) ?? []) {
      if (!row.providerSessionOnly && (!latest || row.receivedAt > latest.receivedAt)) {
        latest = row
      }
    }
    return latest
  }

  isHostListPane = (paneKey: string, worktreeId: string | null | undefined): boolean =>
    isHostListAgentPane(paneKey, worktreeId) &&
    (this.isOwnerWorkPane?.(paneKey, worktreeId) ?? true)

  /** Whether `row` belongs to the owner's host lists, using the same rule as `subscribeHostLists`. */
  isHostListRow(
    row: Pick<AgentStatusIpcPayload, 'paneKey' | 'worktreeId' | 'orchestration' | 'connectionId'>
  ): boolean {
    const worktreeId = resolveAgentStatusWorktreeId(row, { get: this.deps.resolveTabWorktreeId })
    return this.isHostListPane(row.paneKey, worktreeId)
  }

  private emit(change: AgentPaneChange, row?: AgentStatusIpcPayload | null): void {
    // Evaluate ownership only on phase changes that can notify, never on renewals or row removal.
    const checkOwnership =
      (change.kind === 'moved' && change.to !== 'rest') ||
      (change.kind === 'seeded' && change.phase !== 'rest')
    const hostList = checkOwnership
      ? this.isHostListPane(change.paneKey, change.workspace?.worktreeId)
      : isHostListAgentPane(change.paneKey, change.workspace?.worktreeId)
    for (const [listener, hostListsOnly] of this.listeners) {
      if (hostListsOnly && !hostList) {
        continue
      }
      try {
        listener(change, row)
      } catch (error) {
        console.error('[agent-transitions] listener threw', error)
      }
    }
  }
}
