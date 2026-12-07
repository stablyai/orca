import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlyEnforcementLevel,
  WorkerReadOnlyGitBaseline,
  WorkerReadOnlyGitSnapshotStatus,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyStartReceipt,
  WorkerReadOnlyVerification,
  WorkerReadOnlyViolation
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import { entryFingerprintsEqual } from './worker-readonly-entry-fingerprint'
import {
  isDeletedPorcelainStatus,
  isTrackedDirtyPorcelainStatus,
  parseGitPorcelainEntries,
  parseGitPorcelainV1
} from './worker-readonly-porcelain'

const FULL_SESSION_POLICY_AGENTS = new Set(['claude', 'codex'])

function isAddedStatus(status: string): boolean {
  return status === '??' || status[0] === 'A'
}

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
      warning: `Read-only degraded to git_snapshot_only: ${limitation}. Workspace changes will still be checked against the Git baseline on worker_done.`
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

/** Pure comparator for Layer 2 verification on `worker_done`. */
export function compareReadOnlyGitSnapshots(args: {
  baseline: WorkerReadOnlyBaseline | null
  current: WorkerReadOnlyBaseline | null
  sessionPolicy: WorkerReadOnlySessionPolicyStatus
}): WorkerReadOnlyVerification {
  const { baseline, current, sessionPolicy } = args
  const enforced = sessionPolicy === 'enforced'

  if (!baseline) {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'unavailable',
      gitCheck: 'unavailable',
      status: enforced ? 'session_policy_only' : 'unavailable',
      reason: 'No read-only baseline was recorded when this worker started.'
    }
  }
  if (baseline.kind === 'non-git') {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'unavailable',
      gitCheck: 'non_git',
      status: enforced ? 'session_policy_only' : 'unavailable',
      reason: enforced
        ? 'Folder workspace has no Git repository; relied on runtime read-only session policy.'
        : 'Folder workspace has no Git repository and no runtime read-only session policy was enforced.'
    }
  }
  if (baseline.kind === 'remote-host') {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'unavailable',
      gitCheck: 'remote_host_unverified',
      status: enforced ? 'session_policy_only' : 'unavailable',
      reason: enforced
        ? 'Remote host worktree cannot be snapshotted locally; relied on runtime read-only session policy.'
        : 'Remote host worktree cannot be snapshotted locally and no runtime read-only session policy was enforced.'
    }
  }
  if (baseline.sharedWorktree) {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'shared_worktree_unverified',
      gitCheck: 'shared_worktree_unverified',
      status: 'shared_worktree_unverified',
      reason:
        'Shared worktree (--worktree current or active sibling worker): skipped Git snapshot comparison to avoid attributing edits from other sessions.'
    }
  }

  const method = enforced ? 'session_policy_and_git_snapshot' : 'git_snapshot_only'
  if (!current || current.kind !== 'git') {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'unavailable',
      gitCheck: 'unavailable',
      status: 'unavailable',
      reason: 'Could not read current Git state on worker_done to compare against the baseline.'
    }
  }
  const violation = diffGitBaselines(baseline, current)
  if (violation) {
    return {
      readonly: true,
      method,
      gitCheck: 'violation',
      status: 'violation',
      readonlyViolation: violation
    }
  }
  return { readonly: true, method, gitCheck: 'clean', status: 'clean' }
}

function diffGitBaselines(
  baseline: WorkerReadOnlyGitBaseline,
  current: WorkerReadOnlyGitBaseline
): WorkerReadOnlyViolation | null {
  const headRefChanged =
    baseline.headRef !== undefined &&
    current.headRef !== undefined &&
    baseline.headRef !== current.headRef
  const headChanged = baseline.head !== current.head || headRefChanged
  const baselineEntries = parseGitPorcelainEntries(baseline.porcelain)
  const currentEntries = parseGitPorcelainEntries(current.porcelain)
  const added = new Set<string>()
  const modified = new Set<string>()
  const deleted = new Set<string>()
  const renamedFromPaths = new Set<string>()

  for (const [filePath, currentEntry] of currentEntries) {
    const baselineEntry = baselineEntries.get(filePath)
    if (baselineEntry === undefined) {
      if (isDeletedPorcelainStatus(currentEntry.status)) {
        deleted.add(filePath)
      } else if (currentEntry.status[0] === 'R' || currentEntry.status[1] === 'R') {
        added.add(filePath)
        if (currentEntry.origPath) {
          deleted.add(currentEntry.origPath)
          renamedFromPaths.add(currentEntry.origPath)
        }
      } else if (
        currentEntry.status[0] === 'C' ||
        currentEntry.status[1] === 'C' ||
        isAddedStatus(currentEntry.status)
      ) {
        added.add(filePath)
      } else {
        modified.add(filePath)
      }
      continue
    }
    const statusKey = (entry: { status: string; statuses?: string[] }) =>
      entry.statuses ? entry.statuses.join('|') : entry.status
    if (
      statusKey(currentEntry) !== statusKey(baselineEntry) ||
      currentEntry.origPath !== baselineEntry.origPath
    ) {
      if (
        isDeletedPorcelainStatus(currentEntry.status) &&
        !isDeletedPorcelainStatus(baselineEntry.status)
      ) {
        deleted.add(filePath)
      } else {
        modified.add(filePath)
      }
      continue
    }
    const baseDirty = baseline.dirtyFileHashes?.[filePath]
    const currDirty = current.dirtyFileHashes?.[filePath]
    const baseStaged = baseline.stagedFileHashes?.[filePath]
    const currStaged = current.stagedFileHashes?.[filePath]
    if (!entryFingerprintsEqual(baseDirty, currDirty) || baseStaged !== currStaged) {
      modified.add(filePath)
    }
  }

  for (const [filePath, baselineEntry] of baselineEntries) {
    if (!currentEntries.has(filePath) && !renamedFromPaths.has(filePath)) {
      if ((baselineEntry.status === '??' || baselineEntry.status[0] === 'A') && !headChanged) {
        deleted.add(filePath)
      } else {
        modified.add(filePath)
      }
    }
  }

  if (
    !headChanged &&
    added.size === 0 &&
    modified.size === 0 &&
    deleted.size === 0 &&
    baseline.diffHash !== current.diffHash
  ) {
    const fallbackSource = currentEntries.size > 0 ? currentEntries : baselineEntries
    for (const [filePath, entry] of fallbackSource) {
      if (isTrackedDirtyPorcelainStatus(entry.status)) {
        modified.add(filePath)
      }
    }
  }

  const sortedAdded = [...added].sort((a, b) => a.localeCompare(b))
  const sortedModified = [...modified].sort((a, b) => a.localeCompare(b))
  const sortedDeleted = [...deleted].sort((a, b) => a.localeCompare(b))

  if (!headChanged && !sortedAdded.length && !sortedModified.length && !sortedDeleted.length) {
    return null
  }
  return {
    headChanged,
    baselineHead: baseline.head,
    currentHead: current.head,
    added: sortedAdded,
    modified: sortedModified,
    deleted: sortedDeleted
  }
}

export {
  isDeletedPorcelainStatus,
  isTrackedDirtyPorcelainStatus,
  parseGitPorcelainEntries,
  parseGitPorcelainV1
}
export {
  captureReadOnlyGitSnapshot,
  captureWorktreeReadOnlyBaseline,
  verifyWorktreeReadOnlyOnDone
} from './worker-readonly-git-capture'
export {
  parseReadOnlyVerificationFromPayload,
  parseRemoteAttachmentReadOnlyBaseline,
  parseWorkerReadOnlyBaseline,
  parseWorkerReadOnlyStartOptions,
  withWorkerDoneReadOnlyVerification,
  type PersistedWorkerReadOnlyOptions
} from './worker-readonly-options'
