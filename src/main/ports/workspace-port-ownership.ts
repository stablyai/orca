import path from 'node:path'
import { splitWorktreeId } from '../../shared/worktree/id'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../shared/execution-host/worktree-execution-host-resolution'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type {
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { isRuntimeFolderWorkspaceIdForRepo } from '../runtime/workspaces/catalog/runtime-folder-workspace'
import { advertisedUrlWatcher } from './advertised-url-watcher'
import { normalizeWorkspacePortProbes } from './local-workspace-port-attribution'
import {
  scanWorkspacePorts,
  readPortListener,
  type WorkspacePortProbeSource
} from './local-workspace-port-scanner'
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
  const repos = createRepoRowExecutionHostLookup(store.getRepos())
  const probes: WorkspacePortProbe[] = []
  const allMeta = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID, repoId)
  for (const worktreeId in allMeta) {
    if (!Object.hasOwn(allMeta, worktreeId)) {
      continue
    }
    const parsed = splitWorktreeId(worktreeId)
    if (!parsed || (repoId && parsed.repoId !== repoId)) {
      continue
    }
    const meta = allMeta[worktreeId]
    const repo = repos.byHost(parsed.repoId, LOCAL_EXECUTION_HOST_ID)
    if (
      !meta ||
      !repo ||
      !isRepoOnCatalogHost(repo) ||
      (meta.hostId
        ? meta.hostId !== LOCAL_EXECUTION_HOST_ID
        : repos.rowsFor(parsed.repoId).length !== 1)
    ) {
      continue
    }
    const folder = isFolderRepo(repo)
    if (folder && !isRuntimeFolderWorkspaceIdForRepo(repo, worktreeId)) {
      continue
    }
    const worktreePath = folder ? meta.taskFolderRoot || repo.path : parsed.worktreePath
    probes.push({
      id: worktreeId,
      hostId: meta.hostId ?? (folder && meta.instanceId ? LOCAL_EXECUTION_HOST_ID : undefined),
      instanceId: meta.instanceId,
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
        hostId: worktree.hostId,
        instanceId: worktree.instanceId,
        repoId: worktree.repoId,
        displayName: worktree.displayName || path.basename(worktree.path),
        path: worktree.path
      }
    ]
  })
}

function sameLocalWorkspace(
  probe: WorkspacePortProbe | undefined,
  expected: WorkspacePortProbe
): boolean {
  return (
    probe?.hostId === LOCAL_EXECUTION_HOST_ID &&
    probe.instanceId === expected.instanceId &&
    probe.id === expected.id &&
    probe.repoId === expected.repoId &&
    probe.path === expected.path
  )
}

export async function killWorkspacePort(
  store: PortProbeStore,
  args: WorkspacePortKillRequest,
  getProbes: () => readonly WorkspacePortProbe[] | Promise<readonly WorkspacePortProbe[]> = () =>
    getStoreWorkspacePortProbes(store, args.repoId)
): Promise<WorkspacePortKillResult> {
  const { pid } = args
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(args.port)) {
    return { ok: false, reason: 'Invalid process or port.' }
  }
  if (pid === process.pid) {
    return { ok: false, reason: 'Orca cannot stop its own process.' }
  }

  const scan = advertisedUrlWatcher.localScans.begin()
  try {
    const probes = await getProbes()
    const initial = probes.length ? await readPortListener(probes, args) : undefined
    if (!initial) {
      return { ok: false, reason: 'The port is no longer listening.' }
    }
    const { probe, listener } = initial
    if (!probe?.instanceId || probe.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return { ok: false, reason: 'Only workspace-owned local processes can be stopped here.' }
    }

    const current = await getProbes()
    const changed = {
      ok: false,
      reason: 'Workspace ownership changed. Rescan before stopping the process.'
    } as const
    if (scan.wasRemoved(probe.id) || !current.some((row) => sameLocalWorkspace(row, probe))) {
      return changed
    }
    const live = await readPortListener(current, args)
    if (
      !live ||
      !sameLocalWorkspace(live.probe, probe) ||
      live.listener.host !== listener.host ||
      live.listener.socketId !== listener.socketId ||
      live.listener.creationTimeMs !== listener.creationTimeMs ||
      live.listener.processName !== listener.processName ||
      live.listener.cwd !== listener.cwd ||
      live.listener.commandLine !== listener.commandLine ||
      scan.wasRemoved(probe.id) ||
      !sameLocalWorkspace(getCachedStoreWorkspacePortProbes(store).getWorktree(probe.id), probe)
    ) {
      return changed
    }
    return signalPortOwner(pid)
  } finally {
    scan.release()
  }
}

function signalPortOwner(pid: number): WorkspacePortKillResult {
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
