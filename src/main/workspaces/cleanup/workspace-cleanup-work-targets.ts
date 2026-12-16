import { isOpenBotItemStatus, botItemPrRefOfUrl } from '../../../shared/bots/bot-items'
import { readWorkerTerminalHostScope } from '../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { WORKER_DISPATCH_WORKTREE_EXPR } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from '../../bots/bot-item-file-path-containment'
import {
  collectWorktreePrItemRefs,
  toWorktreeReviewView
} from './workspace-cleanup-bot-review-holds'
import { readLocalWorktreeMeta } from './workspace-cleanup-bot-ownership'
import {
  isOwnedCleanupSummary,
  listWorkspaceCleanupOwnedRepos
} from './workspace-cleanup-host-evidence'

/** Names targets only; the normal cleanup pass still proves ownership, release and every hold. */
function dispatchWorktrees(
  db: OrchestrationDb | null,
  dispatchIds: readonly string[],
  releasedOnly: boolean
): string[] {
  if (!db || dispatchIds.length === 0) {
    return []
  }
  const ids = JSON.stringify(dispatchIds)
  const rows = db.db
    .prepare(`
    SELECT w.worktree_id, w.stage, r.release_state, COALESCE(r.host_scope, d.host_scope) AS host_scope
      FROM (SELECT dispatch_id, stage, (${WORKER_DISPATCH_WORKTREE_EXPR}) AS worktree_id
              FROM worker_dispatches WHERE dispatch_id IN (SELECT value FROM json_each(?))) w
      LEFT JOIN dispatch_contexts d ON d.id = w.dispatch_id
      LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = w.dispatch_id
      WHERE NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = w.dispatch_id)
    UNION ALL
    SELECT a.worktree_id, a.stage, r.release_state, r.host_scope
      FROM remote_dispatch_attachments a
      LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = a.dispatch_id
      WHERE a.dispatch_id IN (SELECT value FROM json_each(?))
  `)
    .all(ids, ids)
  return rows.flatMap((row) => {
    const scope = readWorkerTerminalHostScope(
      typeof row.host_scope === 'string' ? row.host_scope : null
    )
    return typeof row.worktree_id === 'string' &&
      (scope.kind === 'absent' || scope.kind === 'local') &&
      (!releasedOnly || row.stage === 'released' || row.release_state === 'released')
      ? [row.worktree_id]
      : []
  })
}

export async function readWorkspaceCleanupWorkTargets({
  runtime,
  store,
  dispatchIds,
  itemUids
}: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  dispatchIds: readonly string[]
  itemUids: readonly string[]
}): Promise<Set<string> | null> {
  const db = runtime.getExistingOrchestrationDb()
  // Crew invalidations can arrive inside an outer transaction that later rolls back.
  if (db?.db.isTransaction) {
    return null
  }
  const targets = new Set(dispatchWorktrees(db, dispatchIds, true))
  const items = itemUids.length > 0 ? await runtime.botItems.existingStore(false) : null
  if (!items) {
    return targets
  }
  const rows = await items.viewRows(itemUids)
  const links = rows.items
    .filter((item) => !isOpenBotItemStatus(item.status))
    .flatMap((item) => rows.links[item.uid] ?? [])
  if (runtime.getExistingOrchestrationDb() !== db || db?.db.isTransaction) {
    return null
  }
  for (const id of dispatchWorktrees(
    db,
    links.filter((link) => link.kind === 'dispatch').map((link) => link.ref),
    false
  )) {
    targets.add(id)
  }
  const files = buildHeldFileAncestorKeySet(
    links.filter((link) => link.kind === 'file').map((link) => link.ref)
  )
  const automations = new Set(
    links.filter((link) => link.kind === 'automation').map((link) => link.ref)
  )
  const prs = new Set(
    links
      .filter((link) => link.kind === 'pr' || link.kind === 'url')
      .flatMap((link) =>
        [link.ref, botItemPrRefOfUrl(link.ref)]
          .filter((ref): ref is string => ref !== null)
          .map((ref) => ref.toLowerCase())
      )
  )
  if (files.size === 0 && automations.size === 0 && prs.size === 0) {
    return targets
  }
  const repos = listWorkspaceCleanupOwnedRepos(store)
  const listing = await runtime.getWorktreePs(100_000)
  const prCache = store.getGitHubCache().pr
  for (const summary of listing.worktrees) {
    if (!isOwnedCleanupSummary(summary, repos)) {
      continue
    }
    const meta = readLocalWorktreeMeta(store, summary.worktreeId)
    if (
      files.has(normalizePathForContainment(summary.path)) ||
      (meta?.automationProvenance && automations.has(meta.automationProvenance.automationId)) ||
      collectWorktreePrItemRefs(
        toWorktreeReviewView(summary.branch, meta),
        repos.get(summary.repoId)!,
        prCache
      ).some((ref) => prs.has(ref.toLowerCase()))
    ) {
      targets.add(summary.worktreeId)
    }
  }
  return targets
}
