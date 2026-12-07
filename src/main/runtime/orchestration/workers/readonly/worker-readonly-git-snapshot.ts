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

const FULL_SESSION_POLICY_AGENTS = new Set(['claude', 'codex'])

/** Parse `git status --porcelain=v1 -uall` into a map of relative path -> 2-char status code. */
export function parseGitPorcelainV1(porcelain: string): Map<string, string> {
  const entries = new Map<string, string>()
  if (!porcelain) {
    return entries
  }
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.length < 4) {
      continue
    }
    const status = line.slice(0, 2)
    let rawPath = line.slice(3)
    if (
      (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') &&
      rawPath.includes(' -> ')
    ) {
      rawPath = rawPath.slice(rawPath.indexOf(' -> ') + 4)
    }
    const normalized = unquotePorcelainPath(rawPath)
    if (normalized) {
      entries.set(normalized, status)
    }
  }
  return entries
}

function unquotePorcelainPath(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return raw
}

export function isDeletedPorcelainStatus(status: string): boolean {
  return status[0] === 'D' || status[1] === 'D'
}

function isAddedStatus(status: string): boolean {
  return status === '??' || status[0] === 'A'
}

export function isTrackedDirtyPorcelainStatus(status: string): boolean {
  return status !== '??' && status !== '!!'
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
      : args.baseline.sharedWorktree
        ? 'shared_worktree_unverified'
        : 'enabled'

  if (sessionPolicy === 'enforced') {
    const enforcement: WorkerReadOnlyEnforcementLevel =
      gitSnapshot === 'enabled' ? 'session_policy_and_git_snapshot' : 'session_policy_only'
    return { enabled: true, enforcement, sessionPolicy, gitSnapshot }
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
  const headChanged = baseline.head !== current.head
  const baselineEntries = parseGitPorcelainV1(baseline.porcelain)
  const currentEntries = parseGitPorcelainV1(current.porcelain)
  const added = new Set<string>()
  const modified = new Set<string>()
  const deleted = new Set<string>()

  for (const [filePath, currentStatus] of currentEntries) {
    const baselineStatus = baselineEntries.get(filePath)
    if (baselineStatus === undefined) {
      if (isDeletedPorcelainStatus(currentStatus)) {
        deleted.add(filePath)
      } else if (isAddedStatus(currentStatus)) {
        added.add(filePath)
      } else {
        modified.add(filePath)
      }
      continue
    }
    if (currentStatus !== baselineStatus) {
      if (isDeletedPorcelainStatus(currentStatus) && !isDeletedPorcelainStatus(baselineStatus)) {
        deleted.add(filePath)
      } else {
        modified.add(filePath)
      }
      continue
    }
    const baseHash = baseline.dirtyFileHashes?.[filePath]
    const currHash = current.dirtyFileHashes?.[filePath]
    if (baseHash !== undefined && currHash !== undefined && baseHash !== currHash) {
      modified.add(filePath)
    }
  }

  for (const [filePath, baselineStatus] of baselineEntries) {
    if (!currentEntries.has(filePath)) {
      if (baselineStatus === '??' && !headChanged) {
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
    for (const [filePath, status] of fallbackSource) {
      if (isTrackedDirtyPorcelainStatus(status)) {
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
