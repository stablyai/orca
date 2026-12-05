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

// PR states arrive through the cache-write listener; these cover the setting and branch or link edits.
const TRIGGER_EVENTS: ReadonlySet<RuntimeClientEvent['type']> = new Set([
  'settingsChanged',
  'worktreesChanged'
])

/** identity: names this host's row alone, where a bare id: also matches another host's same-id row;
 *  a row not yet stamped with an identity has only its id: to go by. */
export function prStatusSyncWriteSelector(
  worktree: Pick<ResolvedWorktree, 'id' | 'identity' | 'instanceId' | 'hostId'>
): string {
  const identityKey = worktree.identity?.key ?? worktreeMetaIdentityKey(worktree.id, worktree)
  return identityKey ? `identity:${identityKey}` : `id:${worktree.id}`
}

type PRStatusSyncRuntime = Pick<
  OrcaRuntimeService,
  'onClientEvent' | 'readResolvedWorktrees' | 'updateManagedWorktreeMeta' | 'getUIState'
>

/** One pass over the workspaces this host owns: desktop main for local/WSL, each orcad for its own. */
export async function syncWorkspaceStatusFromPRs(
  runtime: PRStatusSyncRuntime,
  store: RuntimeStore
): Promise<void> {
  if (!resolveHostOwnedSetting(store.getSettings(), 'syncWorkspaceStatusFromPR')) {
    return
  }
  const repos = listWorkspaceCleanupOwnedRepos(store)
  const prCache = store.getGitHubCache().pr
  const statuses = normalizeWorkspaceStatuses(runtime.getUIState().workspaceStatuses)
  const rows: PRStatusSyncRow[] = []
  // The saved status each move is planned from; a write skips the move if it changed since.
  const savedStatus = new Map<string, string>()
  const selectors = new Map<string, string>()
  for (const worktree of await runtime.readResolvedWorktrees()) {
    const repo = repos.get(worktree.repoId)
    if (
      !repo ||
      (worktree.hostId && normalizeExecutionHostId(worktree.hostId) !== LOCAL_EXECUTION_HOST_ID)
    ) {
      continue
    }
    const pr = readWorkspaceReviewPR(worktree, repo, prCache)
    // Unset reads as the default status, as the move guard reads the saved row.
    savedStatus.set(worktree.id, worktree.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID)
    selectors.set(worktree.id, prStatusSyncWriteSelector(worktree))
    rows.push({
      worktreeId: worktree.id,
      status: getWorkspaceStatus(worktree, statuses),
      // Host-scoped, with no fallback to the unqualified row, which may be another host's.
      syncedLane: (store.getWorktreeMetaForHost
        ? store.getWorktreeMetaForHost(worktree.id, LOCAL_EXECUTION_HOST_ID)
        : store.getWorktreeMeta(worktree.id)
      )?.prStatusSyncLane,
      lane: pr ? getPRGroupKeyForState(pr.state) : null
    })
  }
  for (const { worktreeId, ...updates } of planPRStatusSync(rows, statuses)) {
    const ifWorkspaceStatus = updates.workspaceStatus ? savedStatus.get(worktreeId) : undefined
    // One workspace's failed write must not skip the rest of the pass.
    await runtime
      .updateManagedWorktreeMeta(
        selectors.get(worktreeId) ?? `id:${worktreeId}`,
        ifWorkspaceStatus ? { ...updates, ifWorkspaceStatus } : updates,
        undefined
      )
      .catch((error: unknown) => console.warn(`[pr-status-sync] ${worktreeId} not updated:`, error))
  }
}

/** Reruns the pass after any PR cache write (desktop reads, a headless host's served reads and
 *  backfill alike) and after settings or workspace changes. */
export function startPRStatusSyncRunner(
  runtime: PRStatusSyncRuntime,
  store: RuntimeStore
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let rerun = false
  let disposed = false
  const schedule = (delayMs: number): void => {
    if (disposed || timer) {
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
      await syncWorkspaceStatusFromPRs(runtime, store)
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
    disposed = true
    unsubscribe()
    unsubscribeCache?.()
    if (timer) {
      clearTimeout(timer)
    }
  }
}
