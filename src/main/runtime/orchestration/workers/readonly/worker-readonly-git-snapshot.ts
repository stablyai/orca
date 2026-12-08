import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlyGitBaseline,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyVerification,
  WorkerReadOnlyViolation
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import {
  entryFingerprintsEqual,
  TRUNCATED_DIR_FINGERPRINT_PREFIX
} from './worker-readonly-entry-fingerprint'
import { boundViolationPaths } from './worker-readonly-guarantee'
import {
  isDeletedPorcelainStatus,
  isTrackedDirtyPorcelainStatus,
  parseGitPorcelainEntries,
  parseGitPorcelainV1
} from './worker-readonly-porcelain'

function isAddedStatus(status: string): boolean {
  return status === '??' || status[0] === 'A'
}

function getOwnRecordEntry(
  record: Record<string, string> | undefined,
  key: string
): string | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function hasTruncatedDirectoryFingerprint(record: Record<string, string> | undefined): boolean {
  if (!record) {
    return false
  }
  return Object.values(record).some((fp) => fp.startsWith(TRUNCATED_DIR_FINGERPRINT_PREFIX))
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
  if (baseline.kind === 'unavailable') {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'unavailable',
      gitCheck: 'unavailable',
      status: 'unavailable',
      reason: `Git snapshot capture failed when this worker started (${baseline.reason}); workspace changes were not verified.`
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
    const keptCount = violation.added.length + violation.modified.length + violation.deleted.length
    const totalCount = violation.totalCounts
      ? violation.totalCounts.added + violation.totalCounts.modified + violation.totalCounts.deleted
      : keptCount
    return {
      readonly: true,
      method,
      gitCheck: 'violation',
      status: 'violation',
      gitIgnoredExcluded: true,
      readonlyViolation: violation,
      ...(violation.truncated
        ? {
            reason: `Violation path list truncated to stay within message size limits (${keptCount} of ${totalCount} paths shown).`
          }
        : {})
    }
  }
  if (
    hasTruncatedDirectoryFingerprint(baseline.dirtyFileHashes) ||
    hasTruncatedDirectoryFingerprint(current.dirtyFileHashes)
  ) {
    return {
      readonly: true,
      method: enforced ? 'session_policy_only' : 'unavailable',
      gitCheck: 'unavailable',
      status: 'unavailable',
      reason:
        'Nested directory snapshot hit the entry or depth limit; cannot verify that no deeper files changed.'
    }
  }
  return {
    readonly: true,
    method,
    gitCheck: 'clean',
    status: 'clean',
    gitIgnoredExcluded: true
  }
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
    const baseDirty = getOwnRecordEntry(baseline.dirtyFileHashes, filePath)
    const currDirty = getOwnRecordEntry(current.dirtyFileHashes, filePath)
    const baseStaged = getOwnRecordEntry(baseline.stagedFileHashes, filePath)
    const currStaged = getOwnRecordEntry(current.stagedFileHashes, filePath)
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
    ...boundViolationPaths(sortedAdded, sortedModified, sortedDeleted)
  }
}

export {
  fitReadOnlyVerificationToRelayBudget,
  resolveWorkerReadOnlyGuarantee,
  resolveWorkerReadOnlySessionPolicy
} from './worker-readonly-guarantee'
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
