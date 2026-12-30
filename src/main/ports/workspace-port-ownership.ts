import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../shared/concurrency/deadline-settle-notifier'
import { splitWorktreeId } from '../../shared/worktree/id'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../shared/execution-host/worktree-execution-host-resolution'
import { parseLinuxStartTicks } from '../orcad/instance-lock/parse-linux-start-ticks'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { HOST_COPY, type WorkspacePortHostCopyCode } from '#shared/host-copy/host-copy'
import type {
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { errorMessage } from '../../shared/errors/error-message'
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

// Leave time for routing and the reply within the 15s remote Stop RPC.
const STOP_OWNERSHIP_BUDGET_MS = 12_000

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
    const worktreePath = meta.taskFolderRoot?.trim() || (folder ? repo.path : parsed.worktreePath)
    probes.push({
      id: worktreeId,
      hostId: meta.hostId ?? (folder && meta.instanceId ? LOCAL_EXECUTION_HOST_ID : undefined),
      instanceId: meta.instanceId,
      repoId: parsed.repoId,
      displayName: meta.displayName || path.basename(worktreePath),
      path: worktreePath,
      ...(folder ? {} : { checkoutPath: parsed.worktreePath })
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
        path: worktree.path,
        checkoutPath: worktree.checkoutPath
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

export function refuseWorkspacePortStop(code: WorkspacePortHostCopyCode): WorkspacePortKillResult {
  return { ok: false, reason: HOST_COPY[code], reasonCode: code }
}

export async function killWorkspacePort(
  store: PortProbeStore,
  args: WorkspacePortKillRequest,
  getProbes: () => readonly WorkspacePortProbe[] | Promise<readonly WorkspacePortProbe[]> = () =>
    getStoreWorkspacePortProbes(store),
  protectedPids?: readonly number[]
): Promise<WorkspacePortKillResult> {
  const { pid } = args
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(args.port)) {
    return refuseWorkspacePortStop('workspacePortInvalidTarget')
  }
  if (pid === process.pid || protectedPids?.includes(pid)) {
    return refuseWorkspacePortStop('workspacePortCannotStopSelf')
  }

  const deadline = monotonicNow() + STOP_OWNERSHIP_BUDGET_MS
  const timedOut = refuseWorkspacePortStop('workspacePortOwnershipTimeout')
  const scan = advertisedUrlWatcher.localScans.begin()
  const readOwner = async (expected?: WorkspacePortProbe) => {
    const probes = await getProbes()
    if (
      !probes.length ||
      monotonicNow() >= deadline ||
      (expected &&
        (scan.wasRemoved(expected.id) || !probes.some((row) => sameLocalWorkspace(row, expected))))
    ) {
      return undefined
    }
    const [owner, startTicks] = await Promise.all([
      readPortListener(probes, args, deadline),
      process.platform === 'linux'
        ? readFile(`/proc/${pid}/stat`, 'utf8').then(parseLinuxStartTicks, () => null)
        : null
    ])
    return owner && { ...owner, startTime: owner.listener.creationTimeMs ?? startTicks }
  }
  try {
    const initial = await beforeDeadline(readOwner(), deadline)
    if (initial === DEADLINE_PASSED || monotonicNow() >= deadline) {
      return timedOut
    }
    if (!initial) {
      return refuseWorkspacePortStop('workspacePortNotListening')
    }
    const { probe, listener } = initial
    // Probes cover every repo: another repo's workspace can sit inside this one's Task Folder.
    if (
      !probe?.instanceId ||
      probe.hostId !== LOCAL_EXECUTION_HOST_ID ||
      (args.repoId && probe.repoId !== args.repoId)
    ) {
      return refuseWorkspacePortStop('workspacePortLocalOwnedOnly')
    }

    const live = await beforeDeadline(readOwner(probe), deadline)
    if (live === DEADLINE_PASSED || monotonicNow() >= deadline) {
      return timedOut
    }
    if (
      !live ||
      !sameLocalWorkspace(live.probe, probe) ||
      live.listener.host !== listener.host ||
      live.listener.socketId !== listener.socketId ||
      live.startTime !== initial.startTime ||
      (live.listener.cwd !== listener.cwd && (!initial.matchedByCwd || !live.matchedByCwd)) ||
      (initial.startTime === null &&
        (live.listener.processName !== listener.processName ||
          live.listener.commandLine !== listener.commandLine)) ||
      scan.wasRemoved(probe.id) ||
      !sameLocalWorkspace(getCachedStoreWorkspacePortProbes(store).getWorktree(probe.id), probe)
    ) {
      return refuseWorkspacePortStop('workspacePortOwnershipChanged')
    }
    return monotonicNow() >= deadline ? timedOut : signalPortOwner(pid)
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
    const message = errorMessage(error)
    return message
      ? { ok: false, reason: message }
      : refuseWorkspacePortStop('workspacePortStopFailed')
  }
}

export function scanWorkspacePortProbes(
  source: WorkspacePortProbeSource,
  options?: WorkspacePortScanOptions
): Promise<WorkspacePortScanResult> {
  return scanWorkspacePorts(source, undefined, options)
}
