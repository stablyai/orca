/**
 * The bridge's end state (slice 10): local `\\wsl.localhost` projects that were never moved show
 * offline, and nothing reaches them through the bridge (terminals, agents, Git, file access). Its
 * rollout (the code's percent, a cached policy, or a prerelease QA override; see
 * wsl-bridge-offline-rollout) reaches only installs Stage 2 moves for. It can only turn off mid-run,
 * never on: turning on could pull a live terminal from under the user. Deciding it never touches a
 * distro (E9).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { wslHostMovableDistroOfPath } from '../../../shared/file-access/wsl-paths'
import { wslMappedDrivePathToShare } from '../../../shared/wsl-move/wsl-mapped-drive-share-path'
import { wslMappedDriveLastKnownWslShare } from '../filesystem/wsl-mapped-drive-last-known-read'
import { splitWorktreeId } from '../../../shared/worktree/id'
import {
  WSL_BRIDGE_OFFLINE_CODE,
  wslBridgeOfflineMessage
} from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'

let offline = false
// While on from a rollout: whether Stage 2 still moves for this install. Stage 2 can widen once
// mid-run (a download confirms a policy-decided Stage 2), so the latch is sticky: the first no turns
// offline off for the rest of the run, and a later yes never turns it back on (fails safe).
let stillAllowed: (() => boolean) | null = null
let projectRoots: (() => readonly string[]) | null = null
let cachedRoots: { at: number; keys: readonly string[] } | null = null
// Coalesces catalog walks: a burst of refusals (a scan, a status poll) reads the catalog once.
const ROOTS_TTL_MS = 2_000

/** `whileAllowed`: asked on each use; the first no turns offline off for the rest of the run. */
export function noteWslBridgeOffline(
  on: boolean,
  whileAllowed: (() => boolean) | null = null
): void {
  offline = on
  stillAllowed = on ? whileAllowed : null
}

/** This run's answer; always off away from Windows, where no bridge exists. */
export function wslBridgeOffline(): boolean {
  if (offline && stillAllowed && !stillAllowed()) {
    offline = false
    stillAllowed = null
  }
  return offline && process.platform === 'win32'
}

/**
 * The local project folders (repos, their worktrees, folder workspaces) the offline state covers.
 * Other distro paths, e.g. an agent home a C:\ project's WSL runtime uses, stay reachable.
 */
export function setWslBridgeOfflineProjectRoots(source: (() => readonly string[]) | null): void {
  projectRoots = source
  cachedRoots = null
}

/** The saved rows the offline state reads its roots from; an SSH or host row is never local. */
export type WslBridgeOfflineCatalog = {
  getRepos(): readonly {
    id?: string
    path: string
    connectionId?: string | null
    executionHostId?: string | null
  }[]
  getFolderWorkspaces(): readonly { folderPath: string; connectionId?: string | null }[]
  getAllWorktreeMeta(): Record<string, unknown>
}

/** Local repos and folder workspaces, and the worktrees of those repos. */
export function wslBridgeOfflineProjectRoots(catalog: WslBridgeOfflineCatalog): string[] {
  const repos = catalog
    .getRepos()
    .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
  const repoIds = new Set(repos.flatMap((repo) => (repo.id ? [repo.id] : [])))
  const worktrees = Object.keys(catalog.getAllWorktreeMeta()).flatMap((id) => {
    const parsed = splitWorktreeId(id)
    return parsed && repoIds.has(parsed.repoId) ? [parsed.worktreePath] : []
  })
  const folders = catalog
    .getFolderWorkspaces()
    .filter((folder) => !folder.connectionId)
    .map((folder) => folder.folderPath)
  return [...repos.map((repo) => repo.path), ...folders, ...worktrees]
}

// The mover is the one way out of the offline state: its preview and run read the project through
// the bridge one last time, so work inside them passes. It ends with the move.
const moveScope = new AsyncLocalStorage<true>()

/** Runs a WSL move's preview or run, which may read the offline project it is moving. */
export function runAsWslBridgeMove<T>(work: () => Promise<T>): Promise<T> {
  return moveScope.run(true, work)
}

export function resetWslBridgeOfflineForTests(): void {
  offline = false
  stillAllowed = null
  projectRoots = null
  cachedRoots = null
}

function pathKey(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/**
 * The distro whose own filesystem holds `path`: a `\\wsl.localhost` path, or a drive letter whose
 * last known answer maps into one (never read here). A Windows drive seen through WSL is not one.
 */
function bridgeDistroOf(path: string): { distro: string; key: string } | null {
  const unc = wslHostMovableDistroOfPath(path)
  if (unc) {
    return { distro: unc, key: pathKey(path) }
  }
  const letter = /^([A-Za-z]):[\\/]/.exec(path)?.[1]
  const share = letter ? wslMappedDriveLastKnownWslShare(letter) : null
  const shared = letter && share ? wslMappedDrivePathToShare(path, { letter, share }) : null
  const distro = shared ? wslHostMovableDistroOfPath(shared) : null
  return distro && shared ? { distro, key: pathKey(shared) } : null
}

function rootKeys(): readonly string[] {
  const now = performance.now()
  if (!cachedRoots || now - cachedRoots.at > ROOTS_TTL_MS) {
    let roots: readonly string[] = []
    try {
      roots = projectRoots?.() ?? []
    } catch {
      // An unreadable catalog covers nothing; the bridge's own gates still apply.
    }
    cachedRoots = {
      at: now,
      keys: roots.flatMap((root) => bridgeDistroOf(root)?.key ?? [])
    }
  }
  return cachedRoots.keys
}

/**
 * The distro when `path` is a bridge path at all, whatever the policy: a movable `\\wsl.localhost`
 * path or a drive letter last known to map to one. A distro's drive mount is a Windows folder.
 */
export function wslBridgeDistroOfPath(path: string): string | null {
  return bridgeDistroOf(path)?.distro ?? null
}

/** The distro when `path` sits in a local bridge project while the bridge is offline, else null. */
export function wslBridgeOfflineDistroOfPath(path: string | null | undefined): string | null {
  if (!path || !wslBridgeOffline() || moveScope.getStore()) {
    return null
  }
  const bridge = bridgeDistroOf(path)
  if (!bridge) {
    return null
  }
  const { key } = bridge
  const covered = rootKeys().some((root) => key === root || key.startsWith(`${root}\\`))
  return covered ? bridge.distro : null
}

/**
 * A local bridge project while the bridge is offline. Its own kind, not a stopped distro: no act
 * lifts it, so nothing offers to start the distro or waits for it to run.
 */
export class WslBridgeOfflineError extends Error {
  readonly code = WSL_BRIDGE_OFFLINE_CODE

  constructor(readonly distro: string) {
    super(wslBridgeOfflineMessage(distro))
    this.name = 'WslBridgeOfflineError'
  }
}

/** Refuses any touch of a local bridge project while the bridge is offline, user act or not. */
export function assertWslBridgePathOnline(path: string | null | undefined): void {
  const distro = wslBridgeOfflineDistroOfPath(path)
  if (distro) {
    throw new WslBridgeOfflineError(distro)
  }
}
