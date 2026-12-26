/** The distro, Windows and catalog reads behind the check of a C:\\ project's worktrees in its distro. */
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { getOrcaProfileListState } from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { readProfileProjectTransferState } from '../../orca-profiles/project-transfer/profile-project-domain-state'
import type { Store } from '../../persistence/loading-store/store'
import {
  isWslDistroRunning,
  readWslDistroRunningState
} from '../../wsl/discovery/wsl-background-distro-gate'
import { isThere } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-check'
import type { DistroWorktreeMovePlanDeps } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-plan'
import {
  wslAutomountRootFor,
  wslDrivePathUnderRoots
} from '../../wsl/filesystem/wsl-automount-roots'
import type { WslDriveProjectDeps } from '../../wsl/filesystem/wsl-drive-project-windows-git'
import { assertWslUncPathRunning } from '../../wsl/filesystem/wsl-unc-access-gate'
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
): DistroWorktreeMovePlanDeps {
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
    // Before the root is read, a drive worktree looks foreign and stays blocked.
    drivePathOf: (distro, linuxPath) =>
      wslDrivePathUnderRoots(linuxPath, [wslAutomountRootFor(distro)]),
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

export async function readSavedProfileState(store: Store): Promise<PersistedState> {
  await store.flushPendingOrThrowAsync()
  const { activeProfileId } = getOrcaProfileListState()
  return readProfileProjectTransferState(activeProfileId, getProfileUserDataPath()).state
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
