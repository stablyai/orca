import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../runtime/workspaces/catalog/runtime-worktree-path-identity'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { resolveHostOwnedSetting } from '../../../shared/settings/host-owned-settings'
import { readWorkspaceReviewPR } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { getPRGroupKeyForState } from '../../../shared/workspace-view/workspace-pr-groups'
import {
  DEFAULT_WORKSPACE_STATUS_ID,
  getWorkspaceStatus,
  normalizeWorkspaceStatuses
} from '../../../shared/workspace/status/workspace-statuses'
import {
  planPRStatusSync,
  type PRStatusSyncRow
} from '../../../shared/workspace/status/pr-status-sync'
import { worktreeMetaIdentityKey } from '../../../shared/worktree/identity'
import { listWorkspaceCleanupOwnedRepos } from '../cleanup/workspace-cleanup-host-evidence'

const STARTUP_DELAY_MS = 30_000
const DEBOUNCE_MS = 2_000

// worktreesChanged covers a PR link or branch edit whose PR is already cached, so no cache write follows.
const TRIGGER_EVENTS: ReadonlySet<RuntimeClientEvent['type']> = new Set([
  'settingsChanged',
  'worktreesChanged'
])

/** Plain id: keeps the cheap per-repo lookup; null when no selector can name only this row. */
export function prStatusSyncWriteSelector(
  worktree: Pick<ResolvedWorktree, 'id' | 'identity' | 'instanceId' | 'hostId'>,
  idSharedWithAnotherHost: boolean
): string | null {
  if (!idSharedWithAnotherHost) {
    return `id:${worktree.id}`
  }
  const identityKey = worktree.identity?.key ?? worktreeMetaIdentityKey(worktree.id, worktree)
  return identityKey ? `identity:${identityKey}` : null
}

type PRStatusSyncRuntime = Pick<
  OrcaRuntimeService,
  'onClientEvent' | 'readResolvedWorktrees' | 'updateManagedWorktreeMeta' | 'getUIState'
>

/** One pass over the workspaces this host owns: desktop main for local/WSL, each orcad for its own. */
export async function syncWorkspaceStatusFromPRs(
  runtime: PRStatusSyncRuntime,
  store: RuntimeStore,
  signal?: AbortSignal
): Promise<void> {
  if (!resolveHostOwnedSetting(store.getSettings(), 'syncWorkspaceStatusFromPR')) {
    return
  }
  const repos = listWorkspaceCleanupOwnedRepos(store)
  const prCache = store.getGitHubCache().pr
  const statuses = normalizeWorkspaceStatuses(runtime.getUIState().workspaceStatuses)
  const worktrees = await runtime.readResolvedWorktrees()
  const rowsPerId = new Map<string, number>()
  for (const worktree of worktrees) {
    rowsPerId.set(worktree.id, (rowsPerId.get(worktree.id) ?? 0) + 1)
  }
  const rows: PRStatusSyncRow[] = []
  // The saved status each move is planned from; a write skips the move if it changed since.
  const savedStatus = new Map<string, string>()
  const selectors = new Map<string, string>()
  for (const worktree of worktrees) {
    const repo = repos.get(worktree.repoId)
    if (
      !repo ||
      (worktree.hostId && normalizeExecutionHostId(worktree.hostId) !== LOCAL_EXECUTION_HOST_ID)
    ) {
      continue
    }
    const selector = prStatusSyncWriteSelector(worktree, (rowsPerId.get(worktree.id) ?? 0) > 1)
    if (!selector) {
      continue
    }
    selectors.set(worktree.id, selector)
    savedStatus.set(worktree.id, worktree.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID)
    const pr = readWorkspaceReviewPR(worktree, repo, prCache)
    rows.push({
      worktreeId: worktree.id,
      status: getWorkspaceStatus(worktree, statuses),
      // Read-only and host-scoped: a pass must not migrate rows or read another host's.
      syncedLane: store.peekWorktreeMetaForHost?.(worktree.id, LOCAL_EXECUTION_HOST_ID)
        ?.prStatusSyncLane,
      lane: pr ? getPRGroupKeyForState(pr.state) : null
    })
  }
  for (const { worktreeId, ...updates } of planPRStatusSync(rows, statuses)) {
    const selector = selectors.get(worktreeId)
    // Turning the setting off mid-pass cancels the moves it has not made yet.
    if (
      signal?.aborted ||
      !selector ||
      !resolveHostOwnedSetting(store.getSettings(), 'syncWorkspaceStatusFromPR')
    ) {
      return
    }
    const ifWorkspaceStatus = updates.workspaceStatus ? savedStatus.get(worktreeId) : undefined
    // One workspace's failed write must not skip the rest of the pass.
    await runtime
      .updateManagedWorktreeMeta(
        selector,
        ifWorkspaceStatus ? { ...updates, ifWorkspaceStatus } : updates,
        undefined
      )
      .catch((error: unknown) => console.warn(`[pr-status-sync] ${worktreeId} not updated:`, error))
  }
}

/** Debounced passes on PR cache writes, settings and workspace changes; stopping also ends a pass mid-way. */
export function startPRStatusSyncRunner(
  runtime: PRStatusSyncRuntime,
  store: RuntimeStore
): () => void {
  const stopped = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let rerun = false
  const schedule = (delayMs: number): void => {
    if (stopped.signal.aborted || timer) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      void run()
    }, delayMs)
    timer.unref?.()
  }
  const run = async (): Promise<void> => {
    if (running) {
      rerun = true
      return
    }
    running = true
    try {
      await syncWorkspaceStatusFromPRs(runtime, store, stopped.signal)
    } catch (error) {
      console.warn('[pr-status-sync] pass failed:', error)
    } finally {
      running = false
      if (rerun) {
        rerun = false
        schedule(DEBOUNCE_MS)
      }
    }
  }
  const unsubscribe = runtime.onClientEvent(
    (event) => {
      if (TRIGGER_EVENTS.has(event.type)) {
        schedule(DEBOUNCE_MS)
      }
    },
    { consumesTerminalSideEffects: false }
  )
  const unsubscribeCache = store.onGitHubCacheWritten?.(() => schedule(DEBOUNCE_MS))
  schedule(STARTUP_DELAY_MS)
  return () => {
    stopped.abort()
    unsubscribe()
    unsubscribeCache?.()
    if (timer) {
      clearTimeout(timer)
    }
  }
}
