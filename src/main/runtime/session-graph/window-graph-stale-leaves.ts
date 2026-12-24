import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type {
  RuntimeStatus,
  RuntimeSyncWindowGraph,
  RuntimeSyncWindowGraphResult
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { readTerminalTailPreview } from '../terminal/output/tail/terminal-tail-state'
import type { ScopedTitleAuthorityObserver } from '../construction/runtime-session-state-types'

/** Collects non-null PTY ids from incoming leaves lazily (only needed when a live leaf remounts with ptyId=null). */
export function createLazyIncomingPtyIds(
  leaves: readonly { ptyId: string | null }[]
): () => Set<string> {
  let cached: Set<string> | null = null
  return () => {
    if (!cached) {
      cached = new Set<string>()
      for (const leaf of leaves) {
        if (leaf.ptyId) {
          cached.add(leaf.ptyId)
        }
      }
    }
    return cached
  }
}

/** Bumps stored snapshot versions locally for worktrees whose visible graph changed without a mobile frame. */
export function bumpGraphOnlyMobileChangedWorktrees<T>(
  worktrees: Iterable<string>,
  changedMobileWorktrees: Set<string>,
  snapshots: ReadonlyMap<string, T>,
  bumpVersion: (worktreeId: string, stored: T) => void
): void {
  for (const worktreeId of worktrees) {
    if (changedMobileWorktrees.has(worktreeId)) {
      continue
    }
    const stored = snapshots.get(worktreeId)
    if (!stored) {
      continue
    }
    // Clients discard same-epoch non-increasing versions; bump graph-only changes locally without changing accepted-renderer tracking.
    bumpVersion(worktreeId, stored)
    changedMobileWorktrees.add(worktreeId)
  }
}

/** Builds the recordPtyWorktree payload for a live non-main-owned leaf and notes ownership shifts. */
export function buildNonMainLeafPtyRecordUpdate(args: {
  leaf: { tabId: string; ptyId: string | null }
  existing: RuntimeLeafRecord | undefined
  existingPty: unknown
  paneKey: string
  graphSequence: number
}): {
  connected: true
  lastOutputAt: number | null
  preview: string
  tabId: string
  paneKey: string
  surfaceRecordedAtGraphSequence: number
} {
  const { leaf, existing, existingPty, paneKey, graphSequence } = args
  const samePty = existing !== undefined && existing.ptyId === leaf.ptyId
  return {
    connected: true,
    lastOutputAt: samePty ? existing.lastOutputAt : null,
    preview: samePty
      ? existingPty
        ? (existing.tailPreview ?? '')
        : readTerminalTailPreview(existing)
      : '',
    tabId: leaf.tabId,
    paneKey,
    surfaceRecordedAtGraphSequence: graphSequence
  }
}

/** Notifies scoped title authority if main's owned workspace set changed reference. */
export function trackMainOwnershipShift(
  scoped: ScopedTitleAuthorityObserver | null,
  previousOwned: ReadonlySet<string> | null,
  nextOwned: ReadonlySet<string> | null
): ReadonlySet<string> | null {
  if (scoped && previousOwned && nextOwned && nextOwned !== previousOwned) {
    scoped.recordOwnershipChange(previousOwned, nextOwned)
    return nextOwned
  }
  return previousOwned
}

export type StaleWindowGraphLeavesContext = {
  previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  nextLeaves: Map<string, RuntimeLeafRecord>
  nextPtyIds: Set<string>
  preserveLivePtysDuringReload: boolean
  markPtyColdParked: (ptyId: string) => void
  getIncarnationHandle: (
    ptyId: string
  ) => { handle: string; incarnationId: string | null } | undefined
  getPtyIncarnationId: (ptyId: string) => string | null | undefined
  getHandleByPtyId: (ptyId: string) => string | undefined
  getHandleByLeafKey: (leafKey: string) => string | undefined
  onProcesslessLeafDropped: (leafKey: string) => void
  unbindLeaf: (leafKey: string) => void
  carrySleptLeafHandle: (leafKey: string, nextLeaves: Map<string, RuntimeLeafRecord>) => boolean
  onReloadPreservedLeaf?: (leafKey: string) => void
  invalidateLeafHandle: (leafKey: string) => void
}

/** Retains reload-preserved CLI leaves, drops stale aliases, or invalidates departed leaf handles. */
export function reconcileStaleWindowGraphLeaves(ctx: StaleWindowGraphLeavesContext): void {
  for (const [oldLeafKey, oldLeaf] of ctx.previousLeaves) {
    if (ctx.nextLeaves.has(oldLeafKey)) {
      continue
    }
    if (oldLeaf.ptyId === null) {
      ctx.onProcesslessLeafDropped(oldLeafKey)
    }
    if (oldLeaf.ptyId && !ctx.nextPtyIds.has(oldLeaf.ptyId)) {
      // A cold-parked PTY remains alive without a graph leaf; hold its
      // staged Enter until a live idle frame authorizes submission.
      ctx.markPtyColdParked(oldLeaf.ptyId)
    }
    const retainedIncarnation = oldLeaf.ptyId ? ctx.getIncarnationHandle(oldLeaf.ptyId) : undefined
    if (
      ctx.preserveLivePtysDuringReload &&
      oldLeaf.ptyId &&
      (ctx.getHandleByPtyId(oldLeaf.ptyId) !== undefined ||
        (retainedIncarnation &&
          retainedIncarnation.incarnationId === ctx.getPtyIncarnationId(oldLeaf.ptyId))) &&
      !ctx.nextPtyIds.has(oldLeaf.ptyId)
    ) {
      // CLI agents retain their exported handles while the reloaded renderer rebinds panes.
      ctx.nextLeaves.set(oldLeafKey, oldLeaf)
      ctx.nextPtyIds.add(oldLeaf.ptyId)
      ctx.onReloadPreservedLeaf?.(oldLeafKey)
    } else if (oldLeaf.ptyId && ctx.nextPtyIds.has(oldLeaf.ptyId)) {
      // The new live leaf owns this PTY; drop the stale alias to avoid duplicate handles/React keys.
      // Preserve any shared PTY handle; invalidate leaf-unique handles so old waiters fail instead of hanging.
      const oldHandle = ctx.getHandleByLeafKey(oldLeafKey)
      const incarnationHandle = retainedIncarnation?.handle
      if (
        oldHandle !== undefined &&
        (oldHandle === ctx.getHandleByPtyId(oldLeaf.ptyId) || oldHandle === incarnationHandle)
      ) {
        ctx.unbindLeaf(oldLeafKey)
      } else {
        ctx.invalidateLeafHandle(oldLeafKey)
      }
    } else if (!ctx.carrySleptLeafHandle(oldLeafKey, ctx.nextLeaves)) {
      ctx.invalidateLeafHandle(oldLeafKey)
    }
  }
}

/** Adopts pre-allocated handles, issues dispatch handles, and delivers queued mailbox messages for newly writable leaves. */
export function settleInstalledWindowGraphLeaves(args: {
  leavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  settledLeaves?: Iterable<RuntimeLeafRecord>
  getLeafKey: (tabId: string, leafId: string) => string
  previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  graphWasReady: boolean
  hasOrchestrationDb: boolean
  hasDispatchContexts: boolean
  adoptPreAllocatedHandle: (leaf: RuntimeLeafRecord) => void
  issueHandle: (leaf: RuntimeLeafRecord) => void
  deliverPendingMessagesForPty: (ptyId: string) => void
}): void {
  const {
    leavesByPtyId,
    settledLeaves,
    getLeafKey,
    previousLeaves,
    graphWasReady,
    hasOrchestrationDb,
    hasDispatchContexts,
    adoptPreAllocatedHandle,
    issueHandle,
    deliverPendingMessagesForPty
  } = args
  const settleLeaf = (leaf: RuntimeLeafRecord): void => {
    if (!leaf.ptyId) {
      return
    }
    adoptPreAllocatedHandle(leaf)
    if (hasDispatchContexts) {
      issueHandle(leaf)
    }
    const previousLeaf = previousLeaves.get(getLeafKey(leaf.tabId, leaf.leafId))
    // A pane newly showing a terminal can bind it to the pane's Run or Dispatch mailbox.
    if (
      hasOrchestrationDb &&
      leaf.writable &&
      (!graphWasReady || previousLeaf?.ptyId !== leaf.ptyId || !previousLeaf.writable)
    ) {
      deliverPendingMessagesForPty(leaf.ptyId)
    }
  }
  if (settledLeaves !== undefined) {
    for (const leaf of settledLeaves) {
      settleLeaf(leaf)
    }
    return
  }
  for (const group of leavesByPtyId.values()) {
    for (const leaf of group) {
      settleLeaf(leaf)
    }
  }
}

/** Builds the deferred reply reader for an installed window graph, rejecting superseded publishers. */
export function createWindowGraphSyncReplyReader(args: {
  windowId: number
  windowGraph: number
  includeAgentSenders: boolean | undefined
  graph: RuntimeSyncWindowGraph
  mobileSessionResyncWorktrees: ReadonlySet<string>
  isCurrent: () => boolean
  getNativeChatLaunchDraftResolutions: () => readonly {
    tabId: string
    text: string
    createdAt: number
  }[]
  getStatus: () => RuntimeStatus
  agentSenderGraphReply: (
    base: RuntimeSyncWindowGraph['agentSenderBase']
  ) => Partial<RuntimeSyncWindowGraphResult>
  orchestrationReplySince: (
    base: RuntimeSyncWindowGraph['agentOrchestrationBase']
  ) => Partial<RuntimeSyncWindowGraphResult>
  withPreparedSenders: (
    fn: () => RuntimeSyncWindowGraphResult
  ) => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult>
}): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
  const {
    windowId,
    includeAgentSenders,
    graph,
    mobileSessionResyncWorktrees,
    isCurrent,
    getNativeChatLaunchDraftResolutions,
    getStatus,
    agentSenderGraphReply,
    orchestrationReplySince,
    withPreparedSenders
  } = args
  const skipSenders = includeAgentSenders === false || windowId === HEADLESS_RUNTIME_WINDOW_ID
  const consume = (): RuntimeSyncWindowGraphResult => {
    if (!isCurrent()) {
      throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
    }
    const nativeChatLaunchDraftResolutions = getNativeChatLaunchDraftResolutions().map(
      ({ tabId, text, createdAt }) => ({ tabId, text, createdAt })
    )
    return {
      ...getStatus(),
      ...(skipSenders ? {} : agentSenderGraphReply(graph.agentSenderBase)),
      ...orchestrationReplySince(graph.agentOrchestrationBase),
      ...(nativeChatLaunchDraftResolutions.length > 0 ? { nativeChatLaunchDraftResolutions } : {}),
      ...(mobileSessionResyncWorktrees.size > 0
        ? { mobileSessionResyncWorktrees: [...mobileSessionResyncWorktrees] }
        : {})
    }
  }
  return () => (skipSenders ? consume() : withPreparedSenders(consume))
}

/** Resolves effective ptyId and generation for an incoming leaf, preserving reload-remounting live PTYs. */
export function resolveIncomingLeafPty(
  leaf: { ptyId: string | null },
  existing: RuntimeLeafRecord | undefined,
  preserveLivePtysDuringReload: boolean,
  isRemountingLive: (ptyId: string) => boolean
): { ptyId: string | null; ptyGeneration: number } {
  const ptyId =
    leaf.ptyId === null &&
    existing?.ptyId &&
    (preserveLivePtysDuringReload || isRemountingLive(existing.ptyId))
      ? existing.ptyId
      : leaf.ptyId
  const ptyGeneration =
    existing && existing.ptyId !== ptyId
      ? existing.ptyGeneration + 1
      : (existing?.ptyGeneration ?? 0)
  return { ptyId, ptyGeneration }
}
