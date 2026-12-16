import path from 'node:path'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type {
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { advertisedUrlWatcher } from './advertised-url-watcher'
import { normalizeWorkspacePortProbes } from './local-workspace-port-attribution'
import { scanWorkspacePorts, type WorkspacePortProbeSource } from './local-workspace-port-scanner'
import type { WorkspacePortScanOptions } from './local-workspace-port-scan-state'
import {
  getCachedStoreWorkspacePortProbeSnapshot,
  type PortProbeStore,
  type WorkspacePortProbeSnapshot
} from './workspace-port-probe-cache'

export type WorkspacePortProbeInput = WorkspacePortProbe & {
  /** True only when this host itself runs the workspace. */
  runsHere: boolean
}

function buildStoreWorkspacePortProbes(
  store: PortProbeStore,
  repoId?: string
): WorkspacePortProbe[] {
  const repos = store.getRepos()
  const repoForFilter = repoId ? repos.find((repo) => repo.id === repoId) : undefined
  if (repoId && (!repoForFilter || repoForFilter.connectionId)) {
    return []
  }
  const reposById = repoForFilter ? undefined : new Map(repos.map((repo) => [repo.id, repo]))
  const probes: WorkspacePortProbe[] = []
  const allMeta = store.getAllWorktreeMeta()
  for (const worktreeId in allMeta) {
    if (!Object.hasOwn(allMeta, worktreeId)) {
      continue
    }
    const parsed = splitWorktreeId(worktreeId)
    if (!parsed || (repoId && parsed.repoId !== repoId)) {
      continue
    }
    const repo = repoForFilter ?? reposById?.get(parsed.repoId)
    if (!repo || repo.connectionId) {
      continue
    }
    const meta = allMeta[worktreeId]
    if (!meta) {
      continue
    }
    const worktreePath = isFolderRepo(repo)
      ? (splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? parsed.worktreePath)
      : parsed.worktreePath
    probes.push({
      id: worktreeId,
      repoId: parsed.repoId,
      displayName: meta.displayName || path.basename(worktreePath),
      path: worktreePath
    })
  }
  return probes
}

export function getCachedStoreWorkspacePortProbes(
  store: PortProbeStore,
  repoId?: string
): WorkspacePortProbeSnapshot {
  return getCachedStoreWorkspacePortProbeSnapshot(
    store,
    repoId,
    buildStoreWorkspacePortProbes,
    normalizeWorkspacePortProbes
  )
}

export function getStoreWorkspacePortProbes(
  store: PortProbeStore,
  repoId?: string
): readonly WorkspacePortProbe[] {
  return getCachedStoreWorkspacePortProbes(store, repoId).probes
}

export function hasStoreWorkspacePortProbe(store: PortProbeStore, worktreeId: string): boolean {
  return getCachedStoreWorkspacePortProbes(store).worktreeIds.has(worktreeId)
}

export function filterWorkspacePortProbes(
  worktrees: readonly WorkspacePortProbeInput[],
  repoId?: string
): WorkspacePortProbe[] {
  return worktrees.flatMap((worktree) => {
    if ((repoId && worktree.repoId !== repoId) || !worktree.runsHere) {
      return []
    }
    return [
      {
        id: worktree.id,
        repoId: worktree.repoId,
        displayName: worktree.displayName || path.basename(worktree.path),
        path: worktree.path
      }
    ]
  })
}

export async function killWorkspacePort(
  source: WorkspacePortProbeSource,
  args: WorkspacePortKillRequest
): Promise<WorkspacePortKillResult> {
  if (!Number.isSafeInteger(args.pid) || args.pid <= 0 || !Number.isSafeInteger(args.port)) {
    return { ok: false, reason: 'Invalid process or port.' }
  }

  // Stop authorization needs fresh owner metadata, even during background skip cycles (#11161).
  const removalGeneration = advertisedUrlWatcher.worktreeRemovalGeneration
  const scan = await scanWorkspacePortProbes(source, { requireMetadata: true })
  const port = scan.ports.find(
    (candidate) => candidate.pid === args.pid && candidate.port === args.port
  )

  if (!port) {
    return { ok: false, reason: 'The port is no longer listening.' }
  }
  if (port.kind !== 'workspace') {
    return { ok: false, reason: 'Only workspace-owned local processes can be stopped here.' }
  }
  const pid = port.pid
  if (!pid) {
    return { ok: false, reason: 'The owning process is unknown.' }
  }
  if (pid === process.pid) {
    return { ok: false, reason: 'Orca cannot stop its own process.' }
  }

  // A removed and recreated workspace can have the same ID and path.
  const current = typeof source === 'function' ? await source() : source
  const { worktreeId, repoId, path } = port.owner
  if (
    removalGeneration !== advertisedUrlWatcher.worktreeRemovalGeneration ||
    !current.some(
      (probe) => probe.id === worktreeId && probe.repoId === repoId && probe.path === path
    )
  ) {
    return { ok: false, reason: 'Workspace ownership changed. Rescan before stopping the process.' }
  }

  try {
    process.kill(pid, 'SIGTERM')
    return { ok: true }
  } catch (error) {
    // ESRCH after authorization means the listener already exited; Stop succeeded.
    if ((error as NodeJS.ErrnoException)?.code === 'ESRCH') {
      return { ok: true }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: message || 'Failed to stop the process.' }
  }
}

export function scanWorkspacePortProbes(
  source: WorkspacePortProbeSource,
  options?: WorkspacePortScanOptions
): Promise<WorkspacePortScanResult> {
  return scanWorkspacePorts(source, undefined, options)
}
