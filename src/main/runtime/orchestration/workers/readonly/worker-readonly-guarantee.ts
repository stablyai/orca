import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlyEnforcementLevel,
  WorkerReadOnlyGitSnapshotStatus,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyStartReceipt,
  WorkerReadOnlyViolation
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'

const MAX_VIOLATION_PATHS_TOTAL = 200
// Keeps serialized `readonlyVerification` well below the 64 KiB federated relay envelope cap even when JSON-escaped.
const MAX_VIOLATION_PATHS_BYTES = 12 * 1024

/** Round-robin cap on violation path lists so huge dirty trees never exceed message/relay limits. */
export function boundViolationPaths(
  sortedAdded: string[],
  sortedModified: string[],
  sortedDeleted: string[]
): Pick<WorkerReadOnlyViolation, 'added' | 'modified' | 'deleted' | 'truncated' | 'totalCounts'> {
  const sources = [sortedAdded, sortedModified, sortedDeleted] as const
  const buckets: [string[], string[], string[]] = [[], [], []]
  const indices = [0, 0, 0]
  let kept = 0
  let bytes = 0
  let truncated = false

  while (true) {
    let progressed = false
    for (let b = 0; b < 3; b += 1) {
      const idx = indices[b]
      if (idx >= sources[b].length) {
        continue
      }
      const entry = sources[b][idx]
      const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8') + 1
      if (
        kept >= MAX_VIOLATION_PATHS_TOTAL ||
        (kept > 0 && bytes + entryBytes > MAX_VIOLATION_PATHS_BYTES)
      ) {
        truncated = true
        continue
      }
      buckets[b].push(entry)
      indices[b] = idx + 1
      kept += 1
      bytes += entryBytes
      progressed = true
    }
    if (!progressed) {
      break
    }
  }
  const hasRemaining =
    indices[0] < sortedAdded.length ||
    indices[1] < sortedModified.length ||
    indices[2] < sortedDeleted.length
  if (!truncated && !hasRemaining) {
    return { added: buckets[0], modified: buckets[1], deleted: buckets[2] }
  }
  return {
    added: buckets[0],
    modified: buckets[1],
    deleted: buckets[2],
    truncated: true,
    totalCounts: {
      added: sortedAdded.length,
      modified: sortedModified.length,
      deleted: sortedDeleted.length
    }
  }
}

const FULL_SESSION_POLICY_AGENTS = new Set(['claude', 'codex'])

export function resolveWorkerReadOnlySessionPolicy(args: {
  mode: 'structured' | 'terminal'
  agent: string | null | undefined
  reusesTerminal: boolean
}): WorkerReadOnlySessionPolicyStatus {
  if (args.mode !== 'structured' || args.reusesTerminal) {
    return 'unavailable'
  }
  return args.agent && FULL_SESSION_POLICY_AGENTS.has(args.agent) ? 'enforced' : 'best_effort'
}

function describeSessionPolicyLimitation(args: {
  mode: 'structured' | 'terminal'
  agent: string | null | undefined
  reusesTerminal: boolean
}): string {
  if (args.reusesTerminal) {
    return 'reused sessions cannot apply runtime read-only tool enforcement'
  }
  if (args.mode === 'terminal') {
    return 'terminal mode cannot enforce read-only tool restrictions at runtime'
  }
  const agentName = args.agent ?? 'this agent'
  return `${agentName} does not guarantee full runtime shell/tool read-only enforcement (only structured Claude and Codex enforce full tool/shell allowlists)`
}

/** Build the `worker-start` receipt describing the active read-only guarantee and any degradation warning. */
export function resolveWorkerReadOnlyGuarantee(args: {
  mode: 'structured' | 'terminal'
  agent: string | null | undefined
  reusesTerminal: boolean
  baseline: WorkerReadOnlyBaseline
}): WorkerReadOnlyStartReceipt {
  const sessionPolicy = resolveWorkerReadOnlySessionPolicy(args)
  const gitSnapshot: WorkerReadOnlyGitSnapshotStatus =
    args.baseline.kind === 'non-git'
      ? 'non_git'
      : args.baseline.kind === 'remote-host'
        ? 'remote_host_unverified'
        : args.baseline.sharedWorktree
          ? 'shared_worktree_unverified'
          : 'enabled'

  if (sessionPolicy === 'enforced') {
    const enforcement: WorkerReadOnlyEnforcementLevel =
      gitSnapshot === 'enabled' ? 'session_policy_and_git_snapshot' : 'session_policy_only'
    const warning =
      gitSnapshot === 'remote_host_unverified'
        ? 'Git snapshot verification is unavailable for remote host worktrees; relying on runtime read-only session policy.'
        : undefined
    return {
      enabled: true,
      enforcement,
      sessionPolicy,
      gitSnapshot,
      ...(gitSnapshot === 'enabled' ? { gitIgnoredExcluded: true as const } : {}),
      ...(warning ? { warning } : {})
    }
  }

  const limitation = describeSessionPolicyLimitation(args)
  if (gitSnapshot === 'enabled') {
    return {
      enabled: true,
      enforcement: 'git_snapshot_only',
      sessionPolicy,
      gitSnapshot,
      gitIgnoredExcluded: true,
      warning: `Read-only degraded to git_snapshot_only: ${limitation}. Workspace changes (excluding Git-ignored untracked files) will still be checked against the Git baseline on worker_done.`
    }
  }
  if (gitSnapshot === 'shared_worktree_unverified') {
    return {
      enabled: true,
      enforcement: 'shared_worktree_unverified',
      sessionPolicy,
      gitSnapshot,
      warning: `Read-only guarantee degraded (shared_worktree_unverified): ${limitation}, and Git snapshot verification is skipped on a shared worktree.`
    }
  }
  if (gitSnapshot === 'remote_host_unverified') {
    return {
      enabled: true,
      enforcement: 'unavailable',
      sessionPolicy,
      gitSnapshot,
      warning: `Read-only verification is unavailable: ${limitation}, and Git snapshot verification cannot inspect remote host worktrees locally.`
    }
  }
  return {
    enabled: true,
    enforcement: 'unavailable',
    sessionPolicy,
    gitSnapshot,
    warning: `Read-only verification is unavailable: ${limitation}, and this folder workspace has no Git repository for snapshot verification.`
  }
}
