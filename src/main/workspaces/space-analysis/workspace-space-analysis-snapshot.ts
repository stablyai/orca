import { filterHostOwnedWorkspaceSpaceAnalysis } from '../../../shared/workspace-disk-space/workspace-space-host-scope'
import type { WorkspaceSpaceAnalysis } from '../../../shared/workspace-disk-space/workspace-space-types'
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
} from '../cleanup/workspace-snapshot-prune-index'
import {
  parseWorkspaceSpaceSnapshot,
  readRawSnapshotJsonForPrune,
  stripTopLevelItems,
  withoutWorktreeRows,
  WORKSPACE_SPACE_SNAPSHOT_VERSION
} from './workspace-space-snapshot-rows'

const SNAPSHOT_FILE_NAME = 'orca-workspace-space-analysis.json'
const HOST_OWNED_SNAPSHOT_FILE_NAME = 'orca-workspace-space-analysis-host.json'
const ALL_SNAPSHOT_FILE_NAMES = [SNAPSHOT_FILE_NAME, HOST_OWNED_SNAPSHOT_FILE_NAME] as const

export type WorkspaceSpaceAnalysisSnapshotPruneTarget = WorkspaceSnapshotPruneTarget

const prunedWorkspacesByFile = new Map<string, Map<string, WorkspaceSnapshotPruneTombstone>>()
const activeScansByFile = new Map<string, number>()
const flushedPrunesByFile = new Map<string, Map<string, WorkspaceSnapshotPruneTombstone>>()

function snapshotFileForScope(snapshotDirectory: string, hostOwnedOnly?: boolean): string {
  return sidecarSnapshotFile(
    snapshotDirectory,
    hostOwnedOnly ? HOST_OWNED_SNAPSHOT_FILE_NAME : SNAPSHOT_FILE_NAME
  )
}

function removeFlushedPrunes(
  file: string,
  flushed: ReadonlyMap<string, WorkspaceSnapshotPruneTombstone>
): void {
  const pruned = prunedWorkspacesByFile.get(file)
  if (!pruned) {
    return
  }
  for (const [key, tombstone] of flushed) {
    if (pruned.get(key) === tombstone) {
      pruned.delete(key)
    }
  }
  if (pruned.size === 0) {
    prunedWorkspacesByFile.delete(file)
  }
}

/** Tracks an active scan for a snapshot scope so flushed tombstones are bounded once idle. */
export function beginWorkspaceSpaceSnapshotScan(
  snapshotDirectory: string | undefined,
  options?: { hostOwnedOnly?: boolean }
): () => void {
  if (!snapshotDirectory) {
    return () => {}
  }
  const file = snapshotFileForScope(snapshotDirectory, options?.hostOwnedOnly)
  activeScansByFile.set(file, (activeScansByFile.get(file) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (activeScansByFile.get(file) ?? 1) - 1
    if (remaining > 0) {
      activeScansByFile.set(file, remaining)
      return
    }
    activeScansByFile.delete(file)
    const flushed = flushedPrunesByFile.get(file)
    if (flushed) {
      flushedPrunesByFile.delete(file)
      removeFlushedPrunes(file, flushed)
    }
  }
}

type PersistedWorkspaceSpaceAnalysisSnapshot = {
  version: number
  analysis: WorkspaceSpaceAnalysis
}

async function readSnapshotFile(file: string): Promise<WorkspaceSpaceAnalysis | null> {
  return withSidecarSnapshotQueue(file, async () => {
    const analysis = parseWorkspaceSpaceSnapshot(await readSidecarSnapshot(file).catch(() => null))
    return analysis ? excludeRowsPrunedDuringScan(file, analysis) : null
  })
}

export function readWorkspaceSpaceAnalysisSnapshot(
  snapshotDirectory: string
): Promise<WorkspaceSpaceAnalysis | null> {
  return readSnapshotFile(sidecarSnapshotFile(snapshotDirectory, SNAPSHOT_FILE_NAME))
}

export function readWorkspaceSpaceAnalysisSnapshots(snapshotDirectory: string): Promise<{
  full: WorkspaceSpaceAnalysis | null
  hostOwned: WorkspaceSpaceAnalysis | null
}> {
  return Promise.all([
    readWorkspaceSpaceAnalysisSnapshot(snapshotDirectory),
    readSnapshotFile(sidecarSnapshotFile(snapshotDirectory, HOST_OWNED_SNAPSHOT_FILE_NAME))
  ]).then(([full, hostOwned]) => ({ full, hostOwned }))
}

/** Returns the freshest host-owned analysis from either the dedicated host snapshot or the desktop snapshot. */
export async function readHostOwnedWorkspaceSpaceAnalysisSnapshot(
  snapshotDirectory: string
): Promise<WorkspaceSpaceAnalysis | null> {
  const { full, hostOwned } = await readWorkspaceSpaceAnalysisSnapshots(snapshotDirectory)
  const filteredFull = filterHostOwnedWorkspaceSpaceAnalysis(full)
  if (!hostOwned) {
    return filteredFull
  }
  if (!filteredFull) {
    return hostOwned
  }
  return filteredFull.scannedAt > hostOwned.scannedAt ? filteredFull : hostOwned
}

async function writeSnapshot(file: string, analysis: WorkspaceSpaceAnalysis): Promise<void> {
  await writeSidecarSnapshot(file, {
    version: WORKSPACE_SPACE_SNAPSHOT_VERSION,
    analysis
  } satisfies PersistedWorkspaceSpaceAnalysisSnapshot)
}

/** Snapshot writes are best-effort; analysis can be fetched again. */
export async function persistWorkspaceSpaceAnalysisSnapshot(
  snapshotDirectory: string,
  analysis: WorkspaceSpaceAnalysis,
  options?: { hostOwnedOnly?: boolean }
): Promise<void> {
  const file = snapshotFileForScope(snapshotDirectory, options?.hostOwnedOnly)
  try {
    await withSidecarSnapshotQueue(file, async () => {
      const existing = parseWorkspaceSpaceSnapshot(
        await readSidecarSnapshot(file).catch(() => null)
      )
      if (existing && existing.scannedAt > analysis.scannedAt) {
        return
      }
      await writeSnapshot(file, stripTopLevelItems(excludeRowsPrunedDuringScan(file, analysis)))
      clearSupersededPrunes(file, analysis)
    })
  } catch (error) {
    console.warn('[workspace-space] failed to persist analysis snapshot:', error)
  }
}

/** Register anti-resurrection tombstones without scheduling a sidecar rewrite. */
export function registerWorkspaceSpaceAnalysisSnapshotPruneTombstones(
  snapshotDirectory: string,
  targets: readonly WorkspaceSpaceAnalysisSnapshotPruneTarget[]
): void {
  if (targets.length === 0) {
    return
  }
  for (const name of ALL_SNAPSHOT_FILE_NAMES) {
    registerWorkspaceSnapshotPrunesForFile(
      prunedWorkspacesByFile,
      sidecarSnapshotFile(snapshotDirectory, name),
      targets
    )
  }
}

export function excludeWorkspaceSpaceRowsPrunedDuringScan(
  snapshotDirectory: string,
  analysis: WorkspaceSpaceAnalysis,
  options?: { hostOwnedOnly?: boolean }
): WorkspaceSpaceAnalysis {
  return excludeRowsPrunedDuringScan(
    snapshotFileForScope(snapshotDirectory, options?.hostOwnedOnly),
    analysis
  )
}

function excludeRowsPrunedDuringScan(
  file: string,
  analysis: WorkspaceSpaceAnalysis
): WorkspaceSpaceAnalysis {
  const prunedKeys = activeWorkspaceSnapshotPruneKeys(
    prunedWorkspacesByFile.get(file),
    analysis.scannedAt
  )
  return withoutWorktreeRows(
    analysis,
    (row) =>
      prunedKeys.has(workspaceSnapshotPruneKey(row.worktreeId, row.executionHostId)) ||
      prunedKeys.has(workspaceSnapshotPruneKey(row.worktreeId))
  )
}

function clearSupersededPrunes(file: string, analysis: WorkspaceSpaceAnalysis): void {
  const pruned = prunedWorkspacesByFile.get(file)
  if (!pruned) {
    return
  }
  for (const [key, entry] of pruned) {
    if (entry.prunedAt < analysis.scannedAt) {
      pruned.delete(key)
    }
  }
  if (pruned.size === 0) {
    prunedWorkspacesByFile.delete(file)
  }
}

async function pruneWorkspaceSpaceAnalysisSnapshotsWithRegisteredTombstones(
  snapshotDirectory: string,
  targets: readonly WorkspaceSpaceAnalysisSnapshotPruneTarget[],
  registerTombstones: boolean
): Promise<void> {
  if (targets.length === 0) {
    return
  }
  const targetKeys = workspaceSnapshotPruneTargetKeys(targets)
  await Promise.all(
    ALL_SNAPSHOT_FILE_NAMES.map(async (fileName) => {
      const file = sidecarSnapshotFile(snapshotDirectory, fileName)
      if (registerTombstones) {
        registerWorkspaceSnapshotPrunesForFile(prunedWorkspacesByFile, file, targets)
      }
      try {
        await withSidecarSnapshotQueue(file, async () => {
          const registered = prunedWorkspacesByFile.get(file)
          const coalescedTargetKeys = new Set<string>()
          const flushedTombstones = new Map<string, WorkspaceSnapshotPruneTombstone>()
          for (const key of targetKeys) {
            const tombstone = registered?.get(key)
            if (tombstone) {
              coalescedTargetKeys.add(key)
              flushedTombstones.set(key, tombstone)
            } else if (registerTombstones) {
              coalescedTargetKeys.add(key)
            }
          }
          if (coalescedTargetKeys.size === 0) {
            return
          }
          const read = await readRawSnapshotJsonForPrune(file)
          if (read.status === 'error') {
            return
          }
          const existing = parseWorkspaceSpaceSnapshot(read.parsed)
          if (existing) {
            const next = withoutWorktreeRows(
              existing,
              (row) =>
                coalescedTargetKeys.has(
                  workspaceSnapshotPruneKey(row.worktreeId, row.executionHostId)
                ) || coalescedTargetKeys.has(workspaceSnapshotPruneKey(row.worktreeId))
            )
            if (next !== existing) {
              await writeSnapshot(file, next)
            }
          }
          if ((activeScansByFile.get(file) ?? 0) === 0) {
            removeFlushedPrunes(file, flushedTombstones)
          } else if (flushedTombstones.size > 0) {
            let flushed = flushedPrunesByFile.get(file)
            if (!flushed) {
              flushed = new Map()
              flushedPrunesByFile.set(file, flushed)
            }
            for (const [key, tombstone] of flushedTombstones) {
              flushed.set(key, tombstone)
            }
          }
        })
      } catch (error) {
        console.warn('[workspace-space] failed to prune analysis snapshot:', error)
      }
    })
  )
}

export async function pruneWorkspaceSpaceAnalysisSnapshots(
  snapshotDirectory: string,
  targets: readonly WorkspaceSpaceAnalysisSnapshotPruneTarget[]
): Promise<void> {
  await pruneWorkspaceSpaceAnalysisSnapshotsWithRegisteredTombstones(
    snapshotDirectory,
    targets,
    true
  )
}

/** Flush only tombstones still active for this batch, preserving their original prune time. */
export async function finalizeWorkspaceSpaceAnalysisSnapshotPrunes(
  snapshotDirectory: string,
  targets: readonly WorkspaceSpaceAnalysisSnapshotPruneTarget[]
): Promise<void> {
  await pruneWorkspaceSpaceAnalysisSnapshotsWithRegisteredTombstones(
    snapshotDirectory,
    targets,
    false
  )
}

export async function pruneWorkspaceSpaceAnalysisSnapshot(
  snapshotDirectory: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): Promise<void> {
  await pruneWorkspaceSpaceAnalysisSnapshots(snapshotDirectory, [{ worktreeId, executionHostId }])
}
