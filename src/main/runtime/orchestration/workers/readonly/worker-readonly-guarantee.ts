import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlyEnforcementLevel,
  WorkerReadOnlyGitSnapshotStatus,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyStartReceipt
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'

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
      warning: `Read-only degraded to git_snapshot_only: ${limitation}. Workspace changes (excluding .gitignore-matched files) will still be checked against the Git baseline on worker_done.`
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
