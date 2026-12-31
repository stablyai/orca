import { once } from 'node:events'
import { homedir } from 'node:os'
import { app, shell } from 'electron'
import { spawnDetachedWithoutInheritance } from '@orca/process-host/isolated-detached-spawn'
import { getLinuxRootPackageType } from '../updater/linux-package/linux-update-package-type'
import {
  findWindowsUninstaller,
  resolveOrcaInstallIdentity
} from '../uninstall/orca-install-identity'
import { readLocalCliInstallStatus, removeLocalCliRegistration } from './cli'
import type { UninstallDesktop } from './orca-uninstall'

async function openWindowsUninstaller(appPath: string | null): Promise<void> {
  const uninstaller =
    process.platform === 'win32' && appPath ? await findWindowsUninstaller(appPath) : null
  if (!appPath || !uninstaller) {
    throw new Error('The Orca uninstaller was not found.')
  }
  const child = spawnDetachedWithoutInheritance({ program: uninstaller, args: [], cwd: appPath })
  child.unref()
  // Quit only once it starts; a refused launch rejects to Settings' error toast.
  await once(child, 'spawn')
}

export const uninstallDesktop: UninstallDesktop = {
  identity: () =>
    resolveOrcaInstallIdentity({
      platform: process.platform,
      isPackaged: app.isPackaged,
      exePath: app.getPath('exe'),
      homeDir: homedir(),
      env: process.env,
      linuxPackageType: process.platform === 'linux' ? getLinuxRootPackageType() : null
    }),
  getCliStatus: readLocalCliInstallStatus,
  removeCli: removeLocalCliRegistration,
  reveal: (path) => shell.showItemInFolder(path),
  openWindowsUninstaller,
  quit: () => app.quit()
}
