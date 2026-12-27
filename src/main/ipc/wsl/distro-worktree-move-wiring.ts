/** The distro, Windows and catalog reads behind the check of a C:\\ project's worktrees in its distro. */
import { mkdtemp, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import type { Store } from '../../persistence/loading-store/store'
import {
  isWslDistroRunning,
  readWslDistroRunningState
} from '../../wsl/discovery/wsl-background-distro-gate'
import { isThere } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-check'
import {
  planDistroMoveDriveLinks,
  type DistroMoveDriveLinks
} from '../../wsl/filesystem/distro-worktree-move/distro-worktree-drive-links'
import type { DistroWorktreeMovePlanDeps } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-plan'
import {
  askDistroFolder,
  linuxPathOf,
  readRunningDistroDriveMounts,
  windowsDrivePathOf
} from '../../wsl/filesystem/wsl-drive-unc-mounts'
import type { WindowsDriveMount } from '../../wsl/filesystem/wsl-guest-drive-mountinfo'
import type { WslDriveProjectDeps } from '../../wsl/filesystem/wsl-drive-project-windows-git'
import {
  assertWslUncPathRunning,
  guardWslUncPathAccess
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { isWorktreePathReserved } from '../../workspaces/creation/reserved-worktree-path'
import {
  computeWorktreePath,
  getWorktreePathSettings,
  sanitizeWorktreeName
} from '../../workspaces/paths/worktree-logic'

// A large checkout lists every file; 100,000 files take about 15 MB.
const MAX_GIT_OUTPUT = 128 * 1024 * 1024

export function distroWorktreeMovePlanDeps(
  store: Store,
  projectDeps: WslDriveProjectDeps
): DistroWorktreeMovePlanDeps & {
  linuxPathOf: (distro: string, windowsPath: string) => Promise<string | null>
  planDriveLinks: (projectId: string, moving: ReadonlySet<string>) => Promise<DistroMoveDriveLinks>
} {
  // One request, one answer. A root taken for granted would mix up the drive and the distro.
  const reads = new Map<string, Promise<WindowsDriveMount[]>>()
  const driveMountsOf = (distro: string): Promise<WindowsDriveMount[]> => {
    const read =
      reads.get(distro) ??
      readRunningDistroDriveMounts(distro).then((mounts) => {
        if (typeof mounts === 'string') {
          reads.delete(distro)
          throw new Error('distro_worktree_drive_mounts_unreadable')
        }
        return mounts
      })
    reads.set(distro, read)
    return read
  }
  return {
    ...projectDeps,
    // Host Git on purpose: the check is what Git for Windows sees.
    runWindowsGit: async (args, cwd) =>
      (await gitExecFileAsync(args, { cwd, hostGit: true, maxBuffer: MAX_GIT_OUTPUT })).stdout,
    readDistroState: (distro) => readWslDistroRunningState(distro, { retryUnverifiable: true }),
    runDistroGit: async (distro, args, linuxPath) => {
      const cwd = toWindowsWslUncPath(linuxPath, distro)
      await assertWslUncPathRunning(cwd, distro)
      const { stdout } = await gitExecFileAsync(args, {
        cwd,
        wslDistro: distro,
        optionalLocksDisabled: true,
        maxBuffer: MAX_GIT_OUTPUT,
        beforeStart: () => isWslDistroRunning(distro)
      })
      return stdout
    },
    checkDistroFolder: async (distro, linuxPath) => {
      const folder = toWindowsWslUncPath(linuxPath, distro)
      await assertWslUncPathRunning(folder, distro)
      return checkWorktreeFolder(folder)
    },
    drivePathOf: async (distro, linuxPath) =>
      windowsDrivePathOf(linuxPath, await driveMountsOf(distro)),
    askDistroFolder: async (distro, linuxPath, drivePath) =>
      askDistroFolder(distro, linuxPath, drivePath, await driveMountsOf(distro)),
    linuxPathOf: async (distro, windowsPath) =>
      linuxPathOf(windowsPath, await driveMountsOf(distro)),
    planDriveLinks: async (projectId, moving) => {
      const distro = projectDistro(projectDeps, projectId)
      if (!distro) {
        throw new Error('distro_worktree_project_left_wsl')
      }
      const mounts = await driveMountsOf(distro)
      return planDistroMoveDriveLinks(
        {
          ...projectDeps,
          drivePathOf: (path) => windowsDrivePathOf(path, mounts),
          askDistroFolder: (...paths) => askDistroFolder(distro, ...paths, mounts)
        },
        projectId,
        moving
      )
    },
    canCreateSymlinks,
    newWorktreePath: (repo, name) =>
      computeWorktreePath(
        sanitizeWorktreeName(name, 'win32'),
        repo.path,
        getWorktreePathSettings(repo, store.getSettings())
      ),
    isTaken: async (repo, path) =>
      isWorktreePathReserved(store, repo, path) || (await isThere(path))
  }
}

/** The distro the project runs in; null on Windows or with that distro missing. */
export function projectDistro(
  { getProjects, resolveRuntime }: Pick<WslDriveProjectDeps, 'getProjects' | 'resolveRuntime'>,
  projectId: string
): string | null {
  const project = getProjects().find(({ id }) => id === projectId)
  const runtime = project && resolveRuntime(project)
  return runtime?.status === 'resolved' && runtime.runtime.kind === 'wsl'
    ? runtime.runtime.distro
    : null
}

export function isProjectOnWindows(
  { getProjects, resolveRuntime }: Pick<WslDriveProjectDeps, 'getProjects' | 'resolveRuntime'>,
  projectId: string
): boolean {
  const project = getProjects().find(({ id }) => id === projectId)
  const runtime = project && resolveRuntime(project)
  return runtime?.status === 'resolved' && runtime.runtime.kind !== 'wsl'
}

/** The user's click on Start. One that doesn't come up is then reported as stopped by the check. */
export async function startProjectDistro(
  deps: Pick<WslDriveProjectDeps, 'getProjects' | 'resolveRuntime'>,
  projectId: string
): Promise<void> {
  const distro = projectDistro(deps, projectId)
  if (!distro) {
    return
  }
  const share = toWindowsWslUncPath('/', distro)
  await guardWslUncPathAccess(share, () => stat(share), { wake: true }).catch((error: unknown) => {
    console.warn('[distro-worktree-move] Could not start the distro:', error)
  })
}

/** Windows allows it only to administrators or in developer mode, so it is tried in a temp folder. */
async function canCreateSymlinks(): Promise<boolean> {
  const folder = await mkdtemp(join(tmpdir(), 'orca-symlink-check-'))
  try {
    await symlink('target', join(folder, 'link'), 'file')
    return true
  } catch {
    return false
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
