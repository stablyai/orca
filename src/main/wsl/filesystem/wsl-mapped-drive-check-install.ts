import { installWslMappedDriveChecks } from './wsl-mapped-drive-gate-checks'
import {
  recheckWslMappedDriveInBackground,
  reverifyWslMappedDrive
} from './wsl-mapped-drive-verification'
import { refreshWslMappedDriveForUserAct } from './wsl-mapped-drive-share'
import {
  sameShare,
  confirmWslMappedDriveLetter,
  recheckWslMappedDriveLetterInBackground,
  wslMappedDrivePendingConfirmation
} from './wsl-mapped-drive-wsl-letter-recheck'

/**
 * For the process that owns the store (main, or a backend or orcad core): gives the access gate
 * its mapped-drive checks without importing them into workers.
 */
export function installMainWslMappedDriveChecks(): void {
  installWslMappedDriveChecks({
    recheckInBackground: (path) => recheckWslMappedDriveInBackground(path),
    sameShare,
    pendingConfirmation: wslMappedDrivePendingConfirmation,
    confirmWslLetter: (path) => confirmWslMappedDriveLetter(path),
    recheckWslLetterInBackground: (path) => recheckWslMappedDriveLetterInBackground(path),
    reverify: reverifyWslMappedDrive,
    refreshForUserAct: (path, wake) => refreshWslMappedDriveForUserAct(path, undefined, wake)
  })
}
