import { installWslMappedDriveChecks } from './wsl-mapped-drive-gate-checks'
import {
  recheckWslMappedDriveInBackground,
  recheckWslMappedDriveNow,
  reverifyWslMappedDrive
} from './wsl-mapped-drive-verification'
import { refreshWslMappedDriveForUserAct } from './wsl-mapped-drive-share'

/**
 * For the process that owns the store (main, or a backend or orcad core): gives the access gate
 * its mapped-drive checks without importing them into workers.
 */
export function installMainWslMappedDriveChecks(): void {
  installWslMappedDriveChecks({
    recheckInBackground: (path) => recheckWslMappedDriveInBackground(path),
    recheckNow: recheckWslMappedDriveNow,
    reverify: reverifyWslMappedDrive,
    refreshForUserAct: (path) => refreshWslMappedDriveForUserAct(path)
  })
}
