import { realpath } from 'node:fs/promises'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { blockedWslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'
import type {
  WorkspacePortOwner,
  WorkspacePortProbe
} from '#shared/workspace/ports/workspace-ports'
import type {
  NormalizedWorkspacePortProbe,
  RawListeningPort
} from './local-workspace-port-scan-state'
import type { WorkspacePortPathIndex } from './workspace-port-path-index'
import type { WorkspacePortProbeSnapshot } from './workspace-port-probe-cache'
import { isWslMoveWorkspaceHostOwned } from '../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { bridgeDistroOf } from '../wsl/host-lifecycle/wsl-bridge-offline'

const REALPATH_TIMEOUT_MS = 1_000
const realpathSlots = new PrioritySemaphore(2)
let aliasStart = 0
const pendingRealpaths = new Map<string, Promise<string | null | undefined>>()

function observeRealpath(
  root: string,
  deadline: number,
  normalizeComparablePath: (input: string) => string
): Promise<string | null | undefined> {
  const pending = pendingRealpaths.get(root)
  if (pending) {
    return pending
  }
  const controller = new AbortController()
  const lookup = realpathSlots
    .acquire(0, controller.signal)
    .then((release) => {
      if (controller.signal.aborted || Date.now() >= deadline) {
        release()
        return undefined
      }
      return realpathUnlessWslStopped(root, normalizeComparablePath).finally(release)
    })
    .catch((error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        ? null
        : undefined
    )
    .finally(() => {
      if (pendingRealpaths.get(root) === operation) {
        pendingRealpaths.delete(root)
      }
    })
  const operation = withTimeout(lookup, Math.max(0, deadline - Date.now()), undefined).finally(() =>
    controller.abort()
  )
  pendingRealpaths.set(root, operation)
  return operation
}

/**
 * A WSL root's realpath is a 9P touch that starts a stopped distro. The port scan is background,
 * so it never wakes one: a stopped root's alias stays unknown, as a timed-out lookup's does.
 */
async function realpathUnlessWslStopped(
  root: string,
  normalizeComparablePath: (input: string) => string
): Promise<string | undefined> {
  if (await blockedWslDistroForPath(root)) {
    return undefined
  }
  return normalizeComparablePath(await realpath(root))
}

/** A moved project's kept rows still own their ports, by the paths known here: nothing reads its share. */
function movedProjectRoots(worktrees: readonly WorkspacePortProbe[]): ReadonlySet<string> {
  return new Set(
    worktrees.filter(({ id }) => isWslMoveWorkspaceHostOwned(id)).map(({ path }) => path)
  )
}

function knownShareOf(root: string, normalizeComparablePath: (input: string) => string): string {
  return normalizeComparablePath(bridgeDistroOf(root)?.sharePath ?? root)
}

export async function resolveWorkspacePortProbesWithRealpath(
  worktrees: readonly WorkspacePortProbe[],
  normalizeProbes: (worktrees: readonly WorkspacePortProbe[]) => NormalizedWorkspacePortProbe[],
  normalizeComparablePath: (input: string) => string,
  requireFresh = false
): Promise<{ probes: NormalizedWorkspacePortProbe[]; complete: boolean }> {
  const probes = normalizeProbes(worktrees)
  const paths = [...new Set(worktrees.map((worktree) => worktree.path))]
  paths.push(...paths.splice(0, aliasStart++ % (paths.length || 1)))
  const older = paths.map((workspacePath) => pendingRealpaths.get(workspacePath))
  if (requireFresh) {
    // An older observation may release native work, but its alias cannot authorize this request.
    await Promise.all(older.filter((operation) => operation !== undefined))
  }
  const deadline = Date.now() + REALPATH_TIMEOUT_MS
  const resolvedPaths = new Map<string, string | null | undefined>()
  const moved = movedProjectRoots(worktrees)
  await withTimeout(
    mapWithConcurrency(paths, 2, async (workspacePath, index) => {
      if (moved.has(workspacePath)) {
        resolvedPaths.set(workspacePath, knownShareOf(workspacePath, normalizeComparablePath))
        return
      }
      const old = older[index]
      const blocked = requireFresh && old && pendingRealpaths.get(workspacePath) === old
      if (blocked || Date.now() >= deadline) {
        return
      }
      resolvedPaths.set(
        workspacePath,
        await observeRealpath(workspacePath, deadline, normalizeComparablePath)
      )
    }),
    Math.max(0, deadline - Date.now()),
    []
  )
  const aliases = probes.flatMap((probe) => {
    const normalizedPath = resolvedPaths.get(probe.worktree.path)
    return normalizedPath && normalizedPath !== probe.normalizedPath
      ? [{ ...probe, normalizedPath }]
      : []
  })
  return {
    probes: [...probes, ...aliases],
    complete: paths.every((workspacePath) => resolvedPaths.get(workspacePath) !== undefined)
  }
}

export async function resolveCachedWorkspacePortProbesWithRealpath(
  snapshot: WorkspacePortProbeSnapshot,
  normalizeComparablePath: (input: string) => string,
  now = Date.now()
): Promise<{
  getIndex: () => WorkspacePortPathIndex
  worktreeIds: ReadonlySet<string>
  complete: boolean
  freshlyResolvedPaths: ReadonlySet<string>
}> {
  snapshot.expireAliasesIfDue(now)
  const freshlyResolvedPaths = new Set<string>()
  if (snapshot.isAliasesFresh(now)) {
    return {
      getIndex: () => snapshot.getOrBuildIndex(),
      worktreeIds: snapshot.worktreeIds,
      complete: true,
      freshlyResolvedPaths
    }
  }
  const missingPaths = snapshot.uniquePaths.filter((p) => !snapshot.aliases.has(p))
  if (missingPaths.length > 0) {
    missingPaths.push(...missingPaths.splice(0, aliasStart++ % missingPaths.length))
    const deadline = Date.now() + REALPATH_TIMEOUT_MS
    const moved = movedProjectRoots(snapshot.probes)
    await withTimeout(
      mapWithConcurrency(missingPaths, 2, async (workspacePath) => {
        if (Date.now() >= deadline) {
          return
        }
        const resolved = moved.has(workspacePath)
          ? knownShareOf(workspacePath, normalizeComparablePath)
          : await observeRealpath(workspacePath, deadline, normalizeComparablePath)
        if (resolved !== undefined) {
          snapshot.recordAlias(workspacePath, resolved, now)
          freshlyResolvedPaths.add(workspacePath)
        } else {
          snapshot.invalidateAlias(workspacePath)
        }
      }),
      Math.max(0, deadline - Date.now()),
      []
    )
  }
  return {
    getIndex: () => snapshot.getOrBuildIndex(),
    worktreeIds: snapshot.worktreeIds,
    complete: snapshot.refreshAliasesComplete(),
    freshlyResolvedPaths
  }
}

/** Re-check cached aliases for tracked URL worktrees before reconciliation so repointed symlinks do not misattribute or evict URLs. */
export async function refreshMissingTrackedWorktreeAliasesWithRealpath(
  snapshot: WorkspacePortProbeSnapshot,
  trackedWorktreeIds: Iterable<string>,
  attributedPorts: readonly { port: RawListeningPort; owner: WorkspacePortOwner | undefined }[],
  freshlyResolvedPaths: ReadonlySet<string>,
  normalizeComparablePath: (input: string) => string,
  now = Date.now(),
  timeoutMs = REALPATH_TIMEOUT_MS
): Promise<{ aliasChanged: boolean; complete: boolean }> {
  if (!attributedPorts.some(({ port }) => Boolean(port.cwd || port.commandLine))) {
    return { aliasChanged: false, complete: true }
  }
  const stalePaths: string[] = []
  const seen = new Set<string>()
  for (const worktreeId of trackedWorktreeIds) {
    const workspacePath = snapshot.getWorktree(worktreeId)?.path
    // A moved project's path is never re-read, so its alias can't go stale here.
    if (
      !workspacePath ||
      isWslMoveWorkspaceHostOwned(worktreeId) ||
      freshlyResolvedPaths.has(workspacePath) ||
      seen.has(workspacePath)
    ) {
      continue
    }
    seen.add(workspacePath)
    stalePaths.push(workspacePath)
  }
  if (stalePaths.length === 0) {
    return { aliasChanged: false, complete: true }
  }
  let aliasChanged = false
  let complete = true
  const refreshedPaths = new Set<string>()
  const deadline = Date.now() + timeoutMs
  const finished = await withTimeout(
    mapWithConcurrency(stalePaths, 2, async (workspacePath) => {
      if (Date.now() >= deadline) {
        complete = false
        return
      }
      const resolved = await observeRealpath(workspacePath, deadline, normalizeComparablePath)
      if (resolved !== undefined) {
        refreshedPaths.add(workspacePath)
        if (snapshot.recordAlias(workspacePath, resolved, now)) {
          aliasChanged = true
        }
      } else {
        snapshot.invalidateAlias(workspacePath)
        complete = false
      }
    }).then(() => true),
    Math.max(0, deadline - Date.now()),
    false
  )
  if (!finished) {
    complete = false
  }
  return { aliasChanged, complete: complete && stalePaths.every((p) => refreshedPaths.has(p)) }
}
