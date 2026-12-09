import { installWslMappedDriveChecks } from './wsl-mapped-drive-gate-checks'
import {
  recheckWslMappedDriveInBackground,
  reverifyWslMappedDrive
} from './wsl-mapped-drive-verification'
import { refreshWslMappedDriveForUserAct } from './wsl-mapped-drive-share'

/** Main only: gives the access gate its mapped-drive checks without importing them into workers. */
export function installMainWslMappedDriveChecks(): void {
  installWslMappedDriveChecks({
    recheckInBackground: (path) => recheckWslMappedDriveInBackground(path),
    reverify: reverifyWslMappedDrive,
    refreshForUserAct: (path) => refreshWslMappedDriveForUserAct(path)
  })
}
