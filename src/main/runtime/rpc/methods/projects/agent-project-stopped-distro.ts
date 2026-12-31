import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import { normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import type { Repo } from '#shared/repository/repo-types'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'
import { withoutWin32Namespace } from '../../../../filesystem/win32-namespaced-project-path'
import { cloneUrlFromPaste } from '../../../../git/repositories/cloning/repo-clone-path'
import { findGitRepoRootOfTypedFolder } from '../../../../git/repositories/discovery/enclosing-git-repo'
import { resolveLocalWorkspaceRuntime } from '../../../../workspaces/execution-host/local-project-runtime-resolution'
import { getWorktreeCreationLayout } from '../../../../workspaces/paths/worktree-logic'
import { wslBridgeOffline } from '../../../../wsl/host-lifecycle/wsl-bridge-offline'
import { admitProjectFolder } from '../../../../wsl/host-lifecycle/wsl-offline-project-admission'
import {
  driveLetterToLookUp,
  freshDriveLocality,
  knownDriveLocality
} from '../../../../wsl/filesystem/wsl-drive-project-drive-locality'
import {
  newWindowsDriveProjectRuntimePreference,
  wslHostsTakeNewWork
} from '../../../../wsl/filesystem/wsl-drive-project-new-default'
import { blockedWslDistroForPath } from '../../../../wsl/filesystem/wsl-path-blocked-distro'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { runtimeRepoIsRegistrationCandidate } from '../../../workspaces/catalog/runtime-worktree-selection'
import { runtimePathsEqual } from '../../../workspaces/catalog/runtime-worktree-path-identity'
import { isAgentCommand } from '../../callers/agent-command'
import type { RpcContext } from '../../core'
import {
  distroOf,
  refuseStartInStoppedDistro,
  type StartPlace
} from '../workspaces/agent-start-stopped-distro'

type NewProject = {
  /** The folder to add, or to clone into. */
  path: string
  cloneUrl?: string
  kind?: 'git' | 'folder'
  /** The project the folder joins, when the caller names it. */
  projectId?: string
  hostId?: ExecutionHostId
}

/** Adding a project opens its folder and creates the one for its worktrees; either can start a distro. */
export async function refuseAgentProjectInStoppedDistro(
  context: RpcContext,
  project: NewProject
): Promise<void> {
  if (parseExecutionHostId(project.hostId)?.kind !== 'ssh' && (await isAgentCommand(context))) {
    await refuseStartInStoppedDistro('This project would use', () =>
      newProjectPlaces(context.runtime, project)
    )
  }
}

async function newProjectPlaces(
  runtime: OrcaRuntimeService,
  { path, cloneUrl: pasted, kind, projectId }: NewProject
): Promise<StartPlace[]> {
  const store = runtime.parts.host.requireStore()
  const cloneUrl = pasted === undefined ? undefined : await cloneUrlFromPaste(pasted.trim(), path)
  const { folder, saved } = await admitProjectFolder(store, withoutWin32Namespace(path))
  const source = cloneUrl === undefined ? null : cloneSourceFolder(cloneUrl)
  const read = source === null ? [] : [{ path: source, wslDistro: undefined }]
  if (saved) {
    return read
  }
  const opened = [...read, { path: folder, wslDistro: undefined }]
  const isKnown = (known: string): boolean =>
    store
      .getRepos()
      .some(
        (repo) => runtimeRepoIsRegistrationCandidate(repo) && runtimePathsEqual(repo.path, known)
      )
  const clone = cloneUrl !== undefined
  // Neither gets a worktree folder. A blocked folder must not be read below.
  if (kind === 'folder' || (!clone && isKnown(folder)) || (await anyBlocked(opened))) {
    return opened
  }
  // A folder inside a repository adds the repository.
  const root = clone ? folder : ((await findGitRepoRootOfTypedFolder(folder)) ?? folder)
  if (!clone && isKnown(root)) {
    return opened
  }
  // It is saved under its own remote's project first, then linked to the named one.
  const own = clone ? projectOfRemote(cloneUrl) : projectOfOrigin(root)
  const joins = [await own, ...(projectId ? [projectId] : [])]
  const links = clone ? [] : await worktreeLinks(root)
  const roots = await Promise.all(joins.map((id) => worktreeFolderPlace(store, root, id, links)))
  return [...opened, ...roots]
}

async function anyBlocked(places: StartPlace[]): Promise<boolean> {
  for (const { path } of places) {
    if (await blockedWslDistroForPath(path)) {
      return true
    }
  }
  return false
}

/** The folder Git for Windows opens for a clone from a path or a `file://` address; null for a server. */
function cloneSourceFolder(url: string): string | null {
  const address = /^file:\/\/(.*)$/i.exec(url)?.[1]
  if (address === undefined) {
    return /^(?:[A-Za-z]:|[\\/]{2})/.test(url) ? url : null
  }
  const path = decodeURIComponentOrOriginal(address)
  if (/^\/?[A-Za-z]:/.test(path)) {
    return path.replace(/^\//, '')
  }
  return /^[\\/]/.test(path) ? path : `//${path}`
}

/** A folder joins the project that already has its remote, and that project's runtime. */
async function projectOfOrigin(folder: string): Promise<string | undefined> {
  const { detectGitRemoteIdentity } =
    await import('../../../../workspaces/catalog/repo-git-remote-identity')
  const gitRemoteIdentity = await detectGitRemoteIdentity(folder, LOCAL_EXECUTION_HOST_ID, {
    hostGit: true
  }).catch(() => null)
  return gitRemoteIdentity ? getProjectIdentityKey({ id: '', gitRemoteIdentity }) : undefined
}

function projectOfRemote(remoteUrl: string): string | undefined {
  const canonicalKey = normalizeGitRemoteUrl(remoteUrl)
  return canonicalKey
    ? getProjectIdentityKey({
        id: '',
        gitRemoteIdentity: { canonicalKey, remoteName: 'origin', remoteUrl }
      })
    : undefined
}

/** `readMainCheckoutWorktreeLinks` without blocking; null when the links can't be read. */
async function worktreeLinks(folder: string): Promise<string[] | null> {
  try {
    const gitDir = join(folder, '.git')
    if (!(await readdir(gitDir)).includes('worktrees')) {
      return []
    }
    const root = join(gitDir, 'worktrees')
    const links = await Promise.all(
      (await readdir(root)).map((name) =>
        readFile(join(root, name, 'gitdir'), 'utf8').catch(() => '')
      )
    )
    return links.map((link) => link.trim()).filter(Boolean)
  } catch {
    return null
  }
}

/** As a new project's own drive check: C: is known, any other letter is looked up without opening it. */
async function isWindowsDrive(folder: string): Promise<boolean> {
  const letter = driveLetterToLookUp(folder)
  return (letter ? await freshDriveLocality(letter) : knownDriveLocality(folder)) === 'windows'
}

async function worktreeFolderPlace(
  store: RuntimeStore,
  folder: string,
  projectId: string | undefined,
  links: string[] | null
): Promise<StartPlace> {
  const project = store.getProjects().find((entry) => entry.id === projectId)
  const settings = store.getSettings()
  const repo: Repo = {
    id: project?.sourceRepoIds[0] ?? '',
    path: folder,
    kind: 'git',
    displayName: '',
    badgeColor: '',
    addedAt: 0
  }
  const staysOnWindows =
    wslBridgeOffline() ||
    (!project?.localWindowsRuntimePreference &&
      wslHostsTakeNewWork(settings) &&
      newWindowsDriveProjectRuntimePreference({
        platform: process.platform,
        repo,
        globalWindowsRuntimeDefault: settings.localWindowsRuntimeDefault,
        readWorktreeLinks: () => links,
        driveLocality: () => 'windows'
      }) !== null &&
      (await isWindowsDrive(folder)))
  return {
    path: getWorktreeCreationLayout(repo, settings).path,
    wslDistro: staysOnWindows
      ? undefined
      : distroOf(resolveLocalWorkspaceRuntime(store, repo, folder))
  }
}
