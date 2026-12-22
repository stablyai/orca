import {
  WORKSPACE_CLEANUP_CLASSIFIER_VERSION,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupScanArgs,
  type WorkspaceCleanupScanResult
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../filesystem/sidecar-snapshot-file'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  activeWorkspaceSnapshotPruneKeys,
  registerWorkspaceSnapshotPrunesForFile,
  workspaceSnapshotPruneKey,
  workspaceSnapshotPruneTargetKeys,
  type WorkspaceSnapshotPruneTarget,
  type WorkspaceSnapshotPruneTombstone
} from './workspace-snapshot-prune-index'
import { withRefusedRepoRowsKept } from './workspace-cleanup-refused-repo-rows'

const SNAPSHOT_FILE_NAME = 'orca-workspace-cleanup-scan.json'
const SNAPSHOT_VERSION = 3

export type WorkspaceCleanupScanSnapshotPruneTarget = WorkspaceSnapshotPruneTarget

const prunedWorkspacesByFile = new Map<string, Map<string, WorkspaceSnapshotPruneTombstone>>()

type PersistedWorkspaceCleanupScanSnapshot = {
  version: number
  argsFingerprint: string
  result: WorkspaceCleanupScanResult
}

/** Classifier changes invalidate cached tiers and blockers. */
export function workspaceCleanupScanSnapshotFingerprint(): string {
  return `classifier:${WORKSPACE_CLEANUP_CLASSIFIER_VERSION}|includeAllWorkspaces`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPersistableCandidate(value: unknown): value is WorkspaceCleanupCandidate {
  return (
    isRecord(value) &&
    typeof value.worktreeId === 'string' &&
    typeof value.repoId === 'string' &&
    typeof value.fingerprint === 'string' &&
    (value.connectionId === null || typeof value.connectionId === 'string') &&
    typeof value.executionHostId === 'string' &&
    Array.isArray(value.reasons) &&
    Array.isArray(value.blockers) &&
    isRecord(value.git) &&
    isRecord(value.localContext)
  )
}

function parseSnapshot(parsed: unknown): WorkspaceCleanupScanResult | null {
  if (
    !isRecord(parsed) ||
    parsed.version !== SNAPSHOT_VERSION ||
    parsed.argsFingerprint !== workspaceCleanupScanSnapshotFingerprint()
  ) {
    return null
  }
  const result = parsed.result
  if (
    !isRecord(result) ||
    typeof result.scannedAt !== 'number' ||
    !Array.isArray(result.candidates) ||
    !Array.isArray(result.errors) ||
    !result.candidates.every(isPersistableCandidate)
  ) {
    return null
  }
  return result as unknown as WorkspaceCleanupScanResult
}

export async function readWorkspaceCleanupScanSnapshot(
  directory: string
): Promise<WorkspaceCleanupScanResult | null> {
  const file = sidecarSnapshotFile(directory, SNAPSHOT_FILE_NAME)
  const snapshot = parseSnapshot(await readSidecarSnapshot(file))
  if (!snapshot) {
    return null
  }
  // A focused refresh and stopped WSL carry-over can mix checked and legacy rows in v3.
  const candidates = snapshot.candidates.filter(
    (row) =>
      ('gitLocksChecked' in row && row.gitLocksChecked === true) ||
      row.blockers.includes('wsl-stopped')
  )
  if (candidates.length === snapshot.candidates.length) {
    return snapshot
  }
  return candidates.length ? { ...snapshot, scannedAt: 0, candidates } : null
}

function writeSnapshot(file: string, result: WorkspaceCleanupScanResult): Promise<void> {
  return writeSidecarSnapshot(file, {
    version: SNAPSHOT_VERSION,
    argsFingerprint: workspaceCleanupScanSnapshotFingerprint(),
    result
  } satisfies PersistedWorkspaceCleanupScanSnapshot)
}

function patchCandidates(
  existing: WorkspaceCleanupScanResult,
  fresh: WorkspaceCleanupCandidate[]
): WorkspaceCleanupScanResult {
  const freshById = new Map(fresh.map((candidate) => [candidateSnapshotKey(candidate), candidate]))
  const candidates = existing.candidates.map((candidate) => {
    const key = candidateSnapshotKey(candidate)
    const replacement = freshById.get(key)
    freshById.delete(key)
    return replacement ?? candidate
  })
  candidates.push(...freshById.values())
  // Only a full scan may advance fleet-wide freshness.
  return { ...existing, candidates }
}

function candidateSnapshotKey(
  candidate: Pick<WorkspaceCleanupCandidate, 'executionHostId' | 'worktreeId'>
): string {
  return `${candidate.executionHostId ?? 'local'}\0${candidate.worktreeId}`
}

/** Register anti-resurrection tombstones without scheduling a sidecar rewrite. */
export function registerWorkspaceCleanupScanSnapshotPruneTombstones(
  snapshotDirectory: string,
  targets: readonly WorkspaceCleanupScanSnapshotPruneTarget[]
): void {
  if (targets.length === 0) {
    return
  }
  registerWorkspaceSnapshotPrunesForFile(
    prunedWorkspacesByFile,
    sidecarSnapshotFile(snapshotDirectory, SNAPSHOT_FILE_NAME),
    targets
  )
}

function excludeRowsPrunedDuringScan(
  file: string,
  result: WorkspaceCleanupScanResult
): WorkspaceCleanupScanResult {
  const prunedKeys = activeWorkspaceSnapshotPruneKeys(
    prunedWorkspacesByFile.get(file),
    result.scannedAt
  )
  if (prunedKeys.size === 0) {
    return result
  }
  const candidates = result.candidates.filter(
    (candidate) =>
      !prunedKeys.has(workspaceSnapshotPruneKey(candidate.worktreeId, candidate.executionHostId)) &&
      !prunedKeys.has(workspaceSnapshotPruneKey(candidate.worktreeId))
  )
  return candidates.length === result.candidates.length ? result : { ...result, candidates }
}

function clearSupersededPrunes(
  file: string,
  result: WorkspaceCleanupScanResult,
  broad: boolean
): void {
  const pruned = prunedWorkspacesByFile.get(file)
  if (!pruned) {
    return
  }
  const candidateKeys = broad
    ? undefined
    : new Set(
        result.candidates.flatMap((candidate) => [
          workspaceSnapshotPruneKey(candidate.worktreeId, candidate.executionHostId),
          workspaceSnapshotPruneKey(candidate.worktreeId)
        ])
      )
  for (const [key, entry] of pruned) {
    if (entry.prunedAt < result.scannedAt && (broad || candidateKeys?.has(key))) {
      pruned.delete(key)
    }
  }
  if (pruned.size === 0) {
    prunedWorkspacesByFile.delete(file)
  }
}

// Avoid reading and parsing the full snapshot just to compare scan times.
const lastPersistedScannedAtByFile = new Map<string, number>()
const MAX_PERSISTED_SCAN_FILES = 512

function prunePersistedScanTimes(): void {
  while (lastPersistedScannedAtByFile.size > MAX_PERSISTED_SCAN_FILES) {
    const oldest = lastPersistedScannedAtByFile.keys().next()
    if (oldest.done) {
      return
    }
    lastPersistedScannedAtByFile.delete(oldest.value)
  }
}

export async function persistWorkspaceCleanupScanResult(
  snapshotDirectory: string,
  args: WorkspaceCleanupScanArgs,
  result: WorkspaceCleanupScanResult
): Promise<WorkspaceCleanupScanResult> {
  const file = sidecarSnapshotFile(snapshotDirectory, SNAPSHOT_FILE_NAME)
  // The scan's reply: it gains a refused repo's kept rows, so the dialog shows what the snapshot keeps.
  let shown = result
  try {
    await withSidecarSnapshotQueue(file, async () => {
      const filteredResult = excludeRowsPrunedDuringScan(file, result)
      const checked = filteredResult.candidates.map((row) => ({ ...row, gitLocksChecked: true }))
      // Even an empty worktreeIds array scopes the scan; it cannot replace the fleet snapshot.
      const broad =
        !args.worktreeId && !Array.isArray(args.worktreeIds) && args.includeAllWorkspaces === true
      if (broad) {
        let knownScannedAt = lastPersistedScannedAtByFile.get(file)
        if (knownScannedAt === undefined) {
          knownScannedAt = parseSnapshot(await readSidecarSnapshot(file))?.scannedAt
        }
        if (knownScannedAt !== undefined && knownScannedAt > filteredResult.scannedAt) {
          lastPersistedScannedAtByFile.set(file, knownScannedAt)
          prunePersistedScanTimes()
          return
        }
        // Kept rows pass the same prune tombstones, so a workspace removed mid-scan stays gone.
        const withKeptRows = await withRefusedRepoRowsKept(
          { ...filteredResult, candidates: checked },
          () => readSidecarSnapshot(file).then(parseSnapshot)
        )
        const persisted = excludeRowsPrunedDuringScan(file, withKeptRows)
        if (withKeptRows.candidates !== checked) {
          shown = persisted
        }
        await writeSnapshot(file, persisted)
        lastPersistedScannedAtByFile.set(file, filteredResult.scannedAt)
        prunePersistedScanTimes()
        clearSupersededPrunes(file, result, true)
        return
      }
      if (filteredResult.candidates.length === 0) {
        return
      }
      const existing = parseSnapshot(await readSidecarSnapshot(file))
      // A focused scan cannot establish a fleet-wide baseline.
      if (!existing) {
        return
      }
      await writeSnapshot(file, patchCandidates(existing, checked))
      clearSupersededPrunes(file, result, false)
    })
  } catch (error) {
    console.warn('[workspace-cleanup] failed to persist scan snapshot:', error)
  }
  return shown
}

async function pruneWorkspaceCleanupScanSnapshotsWithRegisteredTombstones(
  snapshotDirectory: string,
  targets: readonly WorkspaceCleanupScanSnapshotPruneTarget[],
  registerTombstones: boolean
): Promise<void> {
  if (targets.length === 0) {
    return
  }
  const file = sidecarSnapshotFile(snapshotDirectory, SNAPSHOT_FILE_NAME)
  const targetKeys = workspaceSnapshotPruneTargetKeys(targets)
  if (registerTombstones) {
    registerWorkspaceSnapshotPrunesForFile(prunedWorkspacesByFile, file, targets)
  }
  try {
    await withSidecarSnapshotQueue(file, async () => {
      const registered = prunedWorkspacesByFile.get(file)
      const coalescedTargetKeys = registerTombstones
        ? targetKeys
        : new Set([...targetKeys].filter((key) => registered?.has(key)))
      if (coalescedTargetKeys.size === 0) {
        return
      }
      const raw = await readSidecarSnapshot(file)
      const existing = parseSnapshot(raw)
      if (!isRecord(raw) || !existing) {
        return
      }
      const candidates = existing.candidates.filter(
        (candidate) =>
          !coalescedTargetKeys.has(
            workspaceSnapshotPruneKey(candidate.worktreeId, candidate.executionHostId)
          ) && !coalescedTargetKeys.has(workspaceSnapshotPruneKey(candidate.worktreeId))
      )
      if (candidates.length === existing.candidates.length) {
        return
      }
      // Pruning cannot certify an older snapshot's lock checks.
      await writeSidecarSnapshot(file, { ...raw, result: { ...existing, candidates } })
    })
  } catch (error) {
    console.warn('[workspace-cleanup] failed to prune scan snapshot:', error)
  }
}

export async function pruneWorkspaceCleanupScanSnapshots(
  snapshotDirectory: string,
  targets: readonly WorkspaceCleanupScanSnapshotPruneTarget[]
): Promise<void> {
  await pruneWorkspaceCleanupScanSnapshotsWithRegisteredTombstones(snapshotDirectory, targets, true)
}

/** Flush only tombstones still active for this batch, preserving their original prune time. */
export async function finalizeWorkspaceCleanupScanSnapshotPrunes(
  snapshotDirectory: string,
  targets: readonly WorkspaceCleanupScanSnapshotPruneTarget[]
): Promise<void> {
  await pruneWorkspaceCleanupScanSnapshotsWithRegisteredTombstones(
    snapshotDirectory,
    targets,
    false
  )
}

export async function pruneWorkspaceCleanupScanSnapshot(
  snapshotDirectory: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): Promise<void> {
  await pruneWorkspaceCleanupScanSnapshots(snapshotDirectory, [{ worktreeId, executionHostId }])
}
