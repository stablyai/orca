import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlyEnforcementLevel,
  WorkerReadOnlyGitSnapshotStatus,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyStartReceipt,
  WorkerReadOnlyVerification,
  WorkerReadOnlyViolation
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import { OrchestrationError } from '../../orchestration-error'

const MAX_VIOLATION_PATHS_TOTAL = 200
// Keeps serialized `readonlyVerification` well below the 64 KiB federated relay envelope cap even when JSON-escaped.
const MAX_VIOLATION_PATHS_BYTES = 12 * 1024
const FEDERATION_RELAY_MAX_BYTES = 64 * 1024

/** Round-robin cap on violation path lists so huge dirty trees never exceed message/relay limits. */
export function boundViolationPaths(
  sortedAdded: string[],
  sortedModified: string[],
  sortedDeleted: string[],
  maxBytes = MAX_VIOLATION_PATHS_BYTES,
  originalCounts?: { added: number; modified: number; deleted: number }
): Pick<WorkerReadOnlyViolation, 'added' | 'modified' | 'deleted' | 'truncated' | 'totalCounts'> {
  const sources = [sortedAdded, sortedModified, sortedDeleted] as const
  const buckets: [string[], string[], string[]] = [[], [], []]
  const indices = [0, 0, 0]
  let kept = 0
  let bytes = 0
  let truncated = originalCounts !== undefined

  while (maxBytes > 0) {
    let progressed = false
    for (let b = 0; b < 3; b += 1) {
      const idx = indices[b]
      if (idx >= sources[b].length) {
        continue
      }
      const entry = sources[b][idx]
      const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8') + 1
      if (kept >= MAX_VIOLATION_PATHS_TOTAL || bytes + entryBytes > maxBytes) {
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
    totalCounts: originalCounts ?? {
      added: sortedAdded.length,
      modified: sortedModified.length,
      deleted: sortedDeleted.length
    }
  }
}

/** Fits the verification beside the full report body: fewer violation paths, then none, then no
 *  `reason`. It is never dropped, so a padded body cannot hide a violation; past that it throws. */
export function fitReadOnlyVerificationToRelayBudget(
  verification: WorkerReadOnlyVerification,
  buildEnvelope: (candidate: WorkerReadOnlyVerification) => string,
  maxBytes = FEDERATION_RELAY_MAX_BYTES
): WorkerReadOnlyVerification {
  if (Buffer.byteLength(buildEnvelope(verification), 'utf8') <= maxBytes) {
    return verification
  }
  const violation = verification.readonlyViolation
  if (!violation) {
    return withoutReasonWithinRelayBudget(verification, buildEnvelope, maxBytes)
  }
  const totalCounts = violation.totalCounts ?? {
    added: violation.added.length,
    modified: violation.modified.length,
    deleted: violation.deleted.length
  }
  const totalPaths = totalCounts.added + totalCounts.modified + totalCounts.deleted
  const makeCandidate = (pathBudgetBytes: number): WorkerReadOnlyVerification => {
    const bounded = boundViolationPaths(
      violation.added,
      violation.modified,
      violation.deleted,
      pathBudgetBytes,
      totalCounts
    )
    const keptPaths = bounded.added.length + bounded.modified.length + bounded.deleted.length
    return {
      ...verification,
      readonlyViolation: { ...violation, ...bounded },
      reason: `Violation path list truncated to stay within message size limits (${keptPaths} of ${totalPaths} paths shown).`
    }
  }
  const emptyCandidate = makeCandidate(0)
  const emptyBytes = Buffer.byteLength(buildEnvelope(emptyCandidate), 'utf8')
  if (emptyBytes > maxBytes) {
    return withoutReasonWithinRelayBudget(emptyCandidate, buildEnvelope, maxBytes)
  }
  const remaining = Math.max(0, maxBytes - emptyBytes - 64)
  // Account for JSON double-escaping inside the relay envelope by halving the byte budget, then step down if needed.
  let budget = Math.floor(remaining / 2)
  while (budget > 0) {
    const candidate = makeCandidate(budget)
    if (Buffer.byteLength(buildEnvelope(candidate), 'utf8') <= maxBytes) {
      return candidate
    }
    budget = Math.floor(budget / 2)
  }
  return emptyCandidate
}

function withoutReasonWithinRelayBudget(
  candidate: WorkerReadOnlyVerification,
  buildEnvelope: (candidate: WorkerReadOnlyVerification) => string,
  maxBytes: number
): WorkerReadOnlyVerification {
  const { reason: _reason, ...minimal } = candidate
  const over = Buffer.byteLength(buildEnvelope(minimal), 'utf8') - maxBytes
  if (over <= 0) {
    return minimal
  }
  throw new OrchestrationError(
    'relay_quota_exceeded',
    `This report is ${over} bytes too large to carry its read-only verification within the 64 KiB relay limit. Shorten the report body by at least ${over} bytes and resend.`,
    { effectsApplied: false }
  )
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
        : args.baseline.kind === 'unavailable'
          ? 'unavailable'
          : args.baseline.sharedWorktree
            ? 'shared_worktree_unverified'
            : 'enabled'
  const captureFailure =
    args.baseline.kind === 'unavailable'
      ? `Git snapshot capture failed (${args.baseline.reason})`
      : null

  if (sessionPolicy === 'enforced') {
    const enforcement: WorkerReadOnlyEnforcementLevel =
      gitSnapshot === 'enabled' ? 'session_policy_and_git_snapshot' : 'session_policy_only'
    const warning =
      gitSnapshot === 'remote_host_unverified'
        ? 'Git snapshot verification is unavailable for remote host worktrees; relying on runtime read-only session policy.'
        : captureFailure
          ? `${captureFailure}; relying on runtime read-only session policy without verifying workspace changes.`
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
    warning: captureFailure
      ? `Read-only verification is unavailable: ${limitation}, and ${captureFailure}.`
      : `Read-only verification is unavailable: ${limitation}, and this folder workspace has no Git repository for snapshot verification.`
  }
}
