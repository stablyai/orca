import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import { withoutWin32Namespace } from '../../../../filesystem/win32-namespaced-project-path'
import { resolveLocalWorkspaceRuntime } from '../../../../workspaces/execution-host/local-project-runtime-resolution'
import { getWorktreeCreationLayout } from '../../../../workspaces/paths/worktree-logic'
import { wslBridgeOffline } from '../../../../wsl/host-lifecycle/wsl-bridge-offline'
import { admitProjectFolder } from '../../../../wsl/host-lifecycle/wsl-offline-project-admission'
import { knownDriveLocality } from '../../../../wsl/filesystem/wsl-drive-project-drive-locality'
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
  clone?: boolean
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
  { path, clone, kind, projectId }: NewProject
): Promise<StartPlace[]> {
  const store = runtime.parts.host.requireStore()
  const { folder, saved } = await admitProjectFolder(store, withoutWin32Namespace(path))
  if (saved) {
    return []
  }
  const opened = { path: folder, wslDistro: undefined }
  const isKnown = store
    .getRepos()
    .some(
      (repo) => runtimeRepoIsRegistrationCandidate(repo) && runtimePathsEqual(repo.path, folder)
    )
  // Neither gets a worktree folder. A blocked folder must not be read below.
  if (kind === 'folder' || (!clone && isKnown) || (await blockedWslDistroForPath(folder))) {
    return [opened]
  }
  const joins = clone
    ? [projectId]
    : [await projectOfOrigin(folder), ...(projectId ? [projectId] : [])]
  const links = clone ? [] : await worktreeLinks(folder)
  return [opened, ...joins.map((id) => worktreeFolderPlace(store, folder, id, links))]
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

function worktreeFolderPlace(
  store: RuntimeStore,
  folder: string,
  projectId: string | undefined,
  links: string[] | null
): StartPlace {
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
        driveLocality: knownDriveLocality
      }) !== null)
  return {
    path: getWorktreeCreationLayout(repo, settings).path,
    wslDistro: staysOnWindows
      ? undefined
      : distroOf(resolveLocalWorkspaceRuntime(store, repo, folder))
  }
}
