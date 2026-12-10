/**
 * The bridge's end state (slice 10): local `\\wsl.localhost` projects that were never moved show
 * offline, and nothing reaches them through the bridge (terminals, agents, Git, file access). Off
 * unless the cached remote WSL hosts policy sets `bridgeOffline` (read only with the internal gate
 * open) or a prerelease QA override does. Fixed for the run, like the gate: a mid-run flip could
 * pull a live terminal from under the user. Deciding it never touches a distro (E9).
 */
import { wslHostMovableDistroOfPath } from '../../../shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { releaseAssetPolicyChannelForAppVersion } from '../../remote-policies/release-asset-policy-live-update'

export const WSL_BRIDGE_OFFLINE_QA_ENV = 'ORCA_QA_WSL_BRIDGE_OFFLINE'

let offline = false
let projectRoots: (() => readonly string[]) | null = null
let cachedRoots: { at: number; keys: readonly string[] } | null = null
// Coalesces catalog walks: a burst of refusals (a scan, a status poll) reads the catalog once.
const ROOTS_TTL_MS = 2_000

/** `on` or `off` on a prerelease build; null when unset, unreadable, or not allowed on this build. */
export function wslBridgeOfflineQaOverride(
  env: Readonly<Record<string, string | undefined>>,
  appVersion: string
): boolean | null {
  const value = env[WSL_BRIDGE_OFFLINE_QA_ENV]?.trim().toLowerCase()
  if (!value || releaseAssetPolicyChannelForAppVersion(appVersion) !== 'next') {
    return null
  }
  return value === 'on' ? true : value === 'off' ? false : null
}

export function noteWslBridgeOffline(on: boolean): void {
  offline = on
}

/** This run's answer; always off away from Windows, where no bridge exists. */
export function wslBridgeOffline(): boolean {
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

export function resetWslBridgeOfflineForTests(): void {
  offline = false
  projectRoots = null
  cachedRoots = null
}

function pathKey(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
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
      keys: roots.filter((root) => wslHostMovableDistroOfPath(root)).map(pathKey)
    }
  }
  return cachedRoots.keys
}

/** The distro when `path` sits in a local bridge project while the bridge is offline, else null. */
export function wslBridgeOfflineDistroOfPath(path: string | null | undefined): string | null {
  if (!path || !wslBridgeOffline()) {
    return null
  }
  const distro = wslHostMovableDistroOfPath(path)
  if (!distro) {
    return null
  }
  const key = pathKey(path)
  const covered = rootKeys().some((root) => key === root || key.startsWith(`${root}\\`))
  return covered ? distro : null
}
