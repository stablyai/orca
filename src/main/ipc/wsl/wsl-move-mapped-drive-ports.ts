/** The move's view of drive letters, mapped into a distro or mounted by it; Windows only. */
import { stat } from 'node:fs/promises'
import type { Store } from '../../persistence/loading-store/store'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { wslMoveDriveLettersInUse } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-mapped-drives'
import { readGuestWorktrees } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-guest-worktrees'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { workspaceIdsNamedByPartition } from '#shared/workspace-session/workspace-session-stranded-partition-adoption'
import {
  workspacesThatMustTravel,
  type WorkspacesMustTravelStore
} from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-workspace-must-travel'
import { windowsGitWorktreeVerdict } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-windows-git-worktrees'
import type { WslMappedDrive } from '#shared/wsl-move/wsl-mapped-drive-paths'
import {
  classifyWslMappedDrive,
  readWslMappedDriveShareNow,
  wslMappedDriveMatches
} from '../../wsl/filesystem/wsl-mapped-drive-share'
import { isWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { wslMappedDriveLastKnownShare } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import type { WslMoveInUseCheck } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

const FOLDER_CHECK_TIMEOUT_MS = 3_000

/** False only on a definite absence; a drive that doesn't answer in time may hold the folder. */
async function windowsFolderExists(path: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((done) => {
    timer = setTimeout(() => done(true), FOLDER_CHECK_TIMEOUT_MS)
  })
  const found = stat(path).then(
    (stats) => stats.isDirectory(),
    (error: unknown) => !isDefinitiveAbsence(error)
  )
  return Promise.race([found, timeout]).finally(() => clearTimeout(timer))
}

export function wslMoveMappedDrivePorts(
  store: Pick<Store, 'getAllWorktreeMeta' | 'getWorkspaceSession'> & WorkspacesMustTravelStore
): Pick<
  WslMoveDriverDeps,
  | 'driveShares'
  | 'windowsGitVerdict'
  | 'isDistroRunning'
  | 'driveWorkspaces'
  | 'workspacesThatMustTravel'
> {
  return process.platform === 'win32'
    ? {
        driveShares: {
          classify: (letter) => classifyWslMappedDrive(letter),
          readNow: (letter) => readWslMappedDriveShareNow(letter)
        },
        windowsGitVerdict: windowsGitWorktreeVerdict,
        isDistroRunning: (distro) => isWslDistroRunning(distro),
        driveWorkspaces: {
          savedWorktreeIds: () => [
            ...Object.keys(store.getAllWorktreeMeta()),
            ...workspaceIdsNamedByPartition(store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID))
          ],
          // Asked right before: the read would start a stopped distro.
          guestWorktrees: async (distro, linuxRepoPath, letters) =>
            (await isWslDistroRunning(distro))
              ? readGuestWorktrees(distro, linuxRepoPath, letters)
              : null,
          windowsFolderExists
        },
        workspacesThatMustTravel: () => workspacesThatMustTravel(store)
      }
    : {}
}

let systemDrive: string | null | undefined

/** `%SystemDrive%`'s letter, read once; null when unset, so every letter stays unverifiable. */
function windowsSystemDriveLetter(): string | null {
  if (systemDrive === undefined) {
    const match = /^([A-Za-z]):\\?$/.exec(process.env.SystemDrive?.trim() ?? '')
    systemDrive = match ? match[1].toUpperCase() : null
  }
  return systemDrive
}

/**
 * For the orchestrator's hold and prune checks, which run in the background: last-known answers
 * only, so it never reads a drive (a mapped share's read can boot its stopped distro). Unknown is
 * in use. The system drive is local (`net use` can't remap a local device), so it is never a share.
 * A failed lookup's null proves nothing; one saved before lookups were recorded is trusted, except
 * to drop a `stateLost` hold, which may guard a decline the set-aside file lost.
 */
export function wslMoveDistroMappedDrivesLastKnown(
  store: Pick<Store, 'getRepos' | 'getFolderWorkspaces'>,
  distro: string,
  check: WslMoveInUseCheck = {}
): readonly WslMappedDrive[] | 'unverifiable' {
  const { mapped, allKnown } = wslMoveDistroKnownMappedDrives(store, distro, check)
  return allKnown ? mapped : 'unverifiable'
}

/** The drives known to map into the distro; `allKnown` is false when another one has no answer. */
export function wslMoveDistroKnownMappedDrives(
  store: Pick<Store, 'getRepos' | 'getFolderWorkspaces'>,
  distro: string,
  check: WslMoveInUseCheck = {}
): { mapped: readonly WslMappedDrive[]; allKnown: boolean } {
  if (process.platform !== 'win32') {
    return { mapped: [], allKnown: true }
  }
  const letters = wslMoveDriveLettersInUse({
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces()
  })
  const mapped: WslMappedDrive[] = []
  let allKnown = true
  for (const letter of letters) {
    if (letter === windowsSystemDriveLetter()) {
      continue
    }
    const known = wslMappedDriveLastKnownShare(letter)
    if (known?.share) {
      if (wslMappedDriveMatches(known.share, distro, undefined)) {
        mapped.push({ letter, share: known.share })
      }
      continue
    }
    if (!known || known.lookup === 'failed' || (!known.lookup && check.droppingLostHold)) {
      allKnown = false
    }
  }
  return { mapped, allKnown }
}
