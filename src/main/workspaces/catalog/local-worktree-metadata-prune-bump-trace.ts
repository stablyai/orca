import { startSpan } from '../../observability/tracer'

/** Why prune inputs changed; one value per call site so traces name the re-arm source. */
export type LocalWorktreeMetadataPruneBumpReason =
  | 'automation-run-finished'
  | 'automation-deleted'
  | 'ssh-pty-leases-removed'
  | 'session-host-removed'
  | 'session-owner-removed'
  | 'missing-worktree-sessions-pruned'
  | 'worktree-metadata-removed'
  | 'repo-retired'

type LocalWorktreeMetadataPruneBumpStats = {
  count: number
  lastAtMs: number
  lastSpanAtMs: number
}

// Cumulative counts ride on every span, so throttled bursts stay countable.
const SPAN_MIN_INTERVAL_MS = 10_000

const statsByReason = new Map<
  LocalWorktreeMetadataPruneBumpReason,
  LocalWorktreeMetadataPruneBumpStats
>()

export function recordLocalWorktreeMetadataPruneBump(
  reason: LocalWorktreeMetadataPruneBumpReason,
  scope: { kind: 'global' } | { kind: 'repos'; repoCount: number }
): void {
  const nowMs = Date.now()
  const previous = statsByReason.get(reason)
  const stats = {
    count: (previous?.count ?? 0) + 1,
    lastAtMs: nowMs,
    lastSpanAtMs: previous?.lastSpanAtMs ?? Number.NEGATIVE_INFINITY
  }
  statsByReason.set(reason, stats)
  if (nowMs - stats.lastSpanAtMs < SPAN_MIN_INTERVAL_MS) {
    return
  }
  stats.lastSpanAtMs = nowMs
  startSpan('worktrees.metadata-prune-bump', {
    attributes: {
      'prune_bump.reason': reason,
      'prune_bump.scope': scope.kind,
      'prune_bump.count': stats.count,
      ...(scope.kind === 'repos' ? { 'prune_bump.repo_count': scope.repoCount } : {}),
      ...(previous ? { 'prune_bump.since_last_ms': nowMs - previous.lastAtMs } : {})
    }
  }).end()
}
