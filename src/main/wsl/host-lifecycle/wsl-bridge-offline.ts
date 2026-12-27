/**
 * The bridge's end state: local `\\wsl.localhost` projects that were never moved show
 * offline, and nothing reaches them through the bridge (terminals, agents, Git, file access). So do
 * `\\wsl.localhost\<d>\mnt\<x>` projects (a Windows drive seen through WSL), which offer their drive
 * path instead of a move. Its rollout (the code's percent, a cached policy, or a prerelease QA
 * override; see wsl-bridge-offline-rollout) reaches only installs Stage 2 moves for. It can only turn
 * off mid-run, never on: turning on could pull a live terminal from under the user. Deciding it never
 * touches a distro.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  parseWslUncPath,
  toWindowsWslUncPath,
  wslHostMovableDistroOfPath,
  wslUncPathSubject,
  type WslUncPathSubject
} from '../../../shared/file-access/wsl-paths'
import { wslMappedDrivePathToShare } from '../../../shared/wsl-move/wsl-mapped-drive-share-path'
import { wslMappedDriveLastKnownWslShare } from '../filesystem/wsl-mapped-drive-last-known-read'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  WSL_BRIDGE_OFFLINE_CODE,
  wslBridgeOfflineMessage
} from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'

let offline = false
let tellBackOnline: (() => void) | null = null
// While on from a rollout: whether Stage 2 still moves for this install. Stage 2 can widen once
// mid-run (a download confirms a policy-decided Stage 2), so the latch is sticky: the first no turns
// offline off for the rest of the run, and a later yes never turns it back on (fails safe).
let stillAllowed: (() => boolean) | null = null
type RootSource = () => readonly WslBridgeOfflineRoot[]
type CoveredRoots = { read: RootSource; cached?: { at: number; keys: readonly RootKey[] } }
let projectRoots: CoveredRoots | null = null
// Coalesces catalog walks: a burst of refusals (a scan, a status poll) reads the catalog once.
const ROOTS_TTL_MS = 2_000

/** `whileAllowed`: asked on each use; the first no turns offline off for the rest of the run. */
export function noteWslBridgeOffline(
  on: boolean,
  whileAllowed: (() => boolean) | null = null
): void {
  const lifted = offline && !on
  offline = on
  stillAllowed = on ? whileAllowed : null
  if (lifted) {
    tellBackOnline?.()
  }
}

/** wsl-bridge-back-online's: kept out of here, as this module is in every worker that reads WSL paths. */
export function setWslBridgeBackOnlineSignal(signal: () => void): void {
  tellBackOnline = signal
}

/** This run's answer; always off away from Windows, where no bridge exists. */
export function wslBridgeOffline(): boolean {
  if (offline && stillAllowed && !stillAllowed()) {
    noteWslBridgeOffline(false)
  }
  return offline && process.platform === 'win32'
}

/**
 * The local project folders (repos, their worktrees, folder workspaces) the offline state covers.
 * Other distro paths, e.g. an agent home a C:\ project's WSL runtime uses, stay reachable.
 */
export function setWslBridgeOfflineProjectRoots(source: RootSource | null): void {
  projectRoots = source && { read: source }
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

/** A covered folder; `driveProject` marks a Windows-drive project's worktree inside a distro. */
export type WslBridgeOfflineRoot = string | { path: string; driveProject: true }

/** Local repos and folder workspaces, and the worktrees of those repos. */
export function wslBridgeOfflineProjectRoots(
  catalog: WslBridgeOfflineCatalog
): WslBridgeOfflineRoot[] {
  const repos = catalog
    .getRepos()
    .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
  const repoIds = new Set(repos.flatMap((repo) => (repo.id ? [repo.id] : [])))
  // A drive project's own folder isn't a bridge path; only its worktrees inside a distro are.
  const driveRepoIds = new Set(
    repos.flatMap((repo) => (repo.id && !bridgeDistroOf(repo.path) ? [repo.id] : []))
  )
  const worktrees = Object.entries(catalog.getAllWorktreeMeta()).flatMap(
    ([id, meta]): WslBridgeOfflineRoot[] => {
      const parsed = splitWorktreeId(id)
      if (!parsed || !repoIds.has(parsed.repoId)) {
        return []
      }
      // A Task Folder's root holds its members beside the anchor; it is offline only with its owner.
      const owner = splitWorktreeIdForFilesystem(id)?.worktreePath
      const taskRoot = owner && bridgeDistroOf(owner) ? taskFolderRootOf(meta) : null
      const paths = taskRoot ? [parsed.worktreePath, taskRoot] : [parsed.worktreePath]
      return driveRepoIds.has(parsed.repoId)
        ? paths.map((path) => ({ path, driveProject: true }))
        : paths
    }
  )
  const folders = catalog
    .getFolderWorkspaces()
    .filter((folder) => !folder.connectionId)
    .map((folder) => folder.folderPath)
  return [...repos.map((repo) => repo.path), ...folders, ...worktrees]
}

function taskFolderRootOf(meta: unknown): string | null {
  const root =
    meta && typeof meta === 'object' && 'taskFolderRoot' in meta ? meta.taskFolderRoot : null
  return typeof root === 'string' && root.trim() ? root : null
}

// The mover is the one way out of the offline state: its preview and run read the project through
// the bridge one last time, so work inside them passes. It ends with the move.
const moveScope = new AsyncLocalStorage<true>()

/** True while offline, outside a move: no local project may be saved inside a distro. */
export function wslBridgeRefusesNewProjects(): boolean {
  return wslBridgeOffline() && !moveScope.getStore()
}

/** Runs a WSL move's preview or run, which may read the offline project it is moving. */
export function runAsWslBridgeMove<T>(work: () => Promise<T>): Promise<T> {
  return moveScope.run(true, work)
}

const chatScope = new AsyncLocalStorage<{ own: CoveredRoots; unmoved: CoveredRoots }>()

/** Runs a moved project's chat work: `own` folders open unless an `unmoved` project holds them too. */
export function runAsWslBridgeChat<T>(
  roots: { own: RootSource; unmoved: RootSource },
  work: () => T
): T {
  return chatScope.run({ own: { read: roots.own }, unmoved: { read: roots.unmoved } }, work)
}

export function resetWslBridgeOfflineForTests(): void {
  offline = false
  stillAllowed = null
  projectRoots = null
}

function pathKey(path: string): string {
  // `\\wsl$` and `\\wsl.localhost`, in any case, name the same share: one key for both.
  const unc = parseWslUncPath(path)
  const spelled = unc ? toWindowsWslUncPath(unc.linuxPath, unc.distro) : path
  return spelled.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/**
 * An offline project's distro; `drive` for a Windows drive seen through it, opened at its drive
 * path; `driveProject` for a Windows-drive project's worktree inside the distro, which no move takes.
 */
export type WslBridgeOfflineSubject = WslUncPathSubject & { driveProject?: true }

/**
 * The distro reaching `path` through the bridge: a `\\wsl.localhost` path (a Windows drive seen
 * through WSL too), or a drive letter whose last known answer maps into the distro's own filesystem
 * (never read here).
 */
export function bridgeDistroOf(
  path: string
): (WslBridgeOfflineSubject & { key: string; sharePath: string }) | null {
  const unc = wslUncPathSubject(path)
  if (unc) {
    return { ...unc, key: pathKey(path), sharePath: path }
  }
  const letter = /^([A-Za-z]):[\\/]/.exec(path)?.[1]
  const share = letter ? wslMappedDriveLastKnownWslShare(letter) : null
  const shared = letter && share ? wslMappedDrivePathToShare(path, { letter, share }) : null
  const distro = shared ? wslHostMovableDistroOfPath(shared) : null
  return distro && shared ? { distro, drive: false, key: pathKey(shared), sharePath: shared } : null
}

type RootKey = { key: string; drive: boolean; driveProject: boolean }

function rootKeys(covered: CoveredRoots): readonly RootKey[] {
  const now = performance.now()
  if (!covered.cached || now - covered.cached.at > ROOTS_TTL_MS) {
    let roots: readonly WslBridgeOfflineRoot[] = []
    try {
      roots = covered.read()
    } catch {
      // An unreadable catalog covers nothing; the bridge's own gates still apply.
    }
    covered.cached = {
      at: now,
      keys: roots.flatMap((root) => {
        const path = typeof root === 'string' ? root : root.path
        const bridge = bridgeDistroOf(path)
        const driveProject = typeof root !== 'string' && root.driveProject
        return bridge ? [{ key: bridge.key, drive: bridge.drive, driveProject }] : []
      })
    }
  }
  return covered.cached.keys
}

function rootsCovering(
  covered: CoveredRoots,
  { key, drive }: { key: string; drive: boolean }
): readonly RootKey[] {
  // A drive path inside a distro-root project stays uncovered, as before drive rows went offline.
  return rootKeys(covered).filter(
    (root) => root.drive === drive && (key === root.key || key.startsWith(`${root.key}\\`))
  )
}

/**
 * The distro when `path` is a bridge path at all, whatever the policy: a movable `\\wsl.localhost`
 * path or a drive letter last known to map to one. A distro's drive mount is a Windows folder.
 */
export function wslBridgeDistroOfPath(path: string): string | null {
  const bridge = bridgeDistroOf(path)
  return bridge && !bridge.drive ? bridge.distro : null
}

/** Set when `path` sits in a local bridge project while the bridge is offline, else null. */
export function wslBridgeOfflineSubjectOfPath(
  path: string | null | undefined
): WslBridgeOfflineSubject | null {
  if (!path || !wslBridgeOffline() || moveScope.getStore()) {
    return null
  }
  const bridge = bridgeDistroOf(path)
  if (!bridge) {
    return null
  }
  const covering = projectRoots ? rootsCovering(projectRoots, bridge) : []
  if (covering.length === 0) {
    return null
  }
  const chat = chatScope.getStore()
  if (
    chat &&
    rootsCovering(chat.own, bridge).length > 0 &&
    rootsCovering(chat.unmoved, bridge).length === 0
  ) {
    return null
  }
  // A bridge project's own root wins: its way back is a move, which a drive project's isn't.
  return covering.every((root) => root.driveProject)
    ? { distro: bridge.distro, drive: bridge.drive, driveProject: true }
    : { distro: bridge.distro, drive: bridge.drive }
}

/** The distro when `path` sits in a local bridge project while the bridge is offline, else null. */
export function wslBridgeOfflineDistroOfPath(path: string | null | undefined): string | null {
  return wslBridgeOfflineSubjectOfPath(path)?.distro ?? null
}

/**
 * A local bridge project while the bridge is offline. Its own kind, not a stopped distro: no act
 * lifts it, so nothing offers to start the distro or waits for it to run.
 */
export class WslBridgeOfflineError extends Error {
  readonly code = WSL_BRIDGE_OFFLINE_CODE

  constructor(
    readonly distro: string,
    readonly drive = false,
    readonly driveProject = false
  ) {
    super(wslBridgeOfflineMessage(distro, drive, driveProject))
    this.name = 'WslBridgeOfflineError'
  }
}

/** Refuses any touch of a local bridge project while the bridge is offline, user act or not. */
export function assertWslBridgePathOnline(path: string | null | undefined): void {
  const subject = wslBridgeOfflineSubjectOfPath(path)
  if (subject) {
    throw new WslBridgeOfflineError(subject.distro, subject.drive, subject.driveProject)
  }
}
