import { app } from 'electron'
import { createWslDistroHolder } from '../../wsl/discovery/wsl-distro-holder'
import type { WslDistroHolder } from '../../wsl/discovery/wsl-distro-holder-types'
import { ensureWindowsAppDataPath } from '../windows-startup/windows-app-data-path'

/** The NSIS uninstaller's flag (config/nsis/orca-installer-hooks.nsh); keep the two in sync. */
export const WSL_HOLDER_UNINSTALL_FLAG = '--orca-uninstall-release-wsl-holders'
/** Added only by the last install for this user: its HKCU/HKLM twin shares these hosts' servers. */
export const WSL_SERVER_UNINSTALL_FLAG = '--orca-uninstall-stop-wsl-servers'

// Uninstall must finish even if the process table or a distro never answers.
const UNINSTALL_RELEASE_TIMEOUT_MS = 60_000

/** Each running host's server first, best effort, while its holder still keeps the distro up; then
 * the holders. Exit code 0 only when every recorded holder is proven gone. */
export async function releaseWslHoldersForUninstall(
  holder: WslDistroHolder,
  serverUserDataPath?: string
): Promise<number> {
  if (serverUserDataPath !== undefined) {
    // Never changes the exit code: a server left running costs memory, not a broken uninstall.
    try {
      const { stopWslHostServersForUninstall, wslHostUninstallStopDependencies } =
        await import('../../wsl/host-lifecycle/add-and-remove/wsl-host-uninstall-server-stop')
      await stopWslHostServersForUninstall(wslHostUninstallStopDependencies(serverUserDataPath))
    } catch (error) {
      console.warn('[wsl] uninstall could not stop WSL host servers:', error)
    }
  }
  try {
    const released = await holder.releaseAll({ forUninstall: true })
    for (const { distro, state } of released) {
      if (state !== 'exited') {
        console.warn(`[wsl] uninstall left the ${distro} holder ${state}`)
      }
    }
    return released.every(({ state }) => state === 'exited') ? 0 : 1
  } catch (error) {
    console.warn('[wsl] uninstall could not release WSL distro holders:', error)
    return 1
  }
}

/** Uninstall only: ends the holders this profile recorded and its hosts' servers, so distros can stop. */
export function runWslHolderUninstallPreflight(argv: readonly string[] = process.argv): boolean {
  if (!argv.includes(WSL_HOLDER_UNINSTALL_FLAG)) {
    return false
  }
  // Armed first: nothing below may leave the uninstaller waiting on an error box.
  const timeout = setTimeout(() => app.exit(1), UNINSTALL_RELEASE_TIMEOUT_MS)
  let holder: WslDistroHolder
  let userDataPath: string
  try {
    process.env.ORCA_BACKGROUND_LAUNCH = '1'
    // The same userData the app records holders under; before any other preflight step.
    ensureWindowsAppDataPath(app)
    userDataPath = app.getPath('userData')
    holder = createWslDistroHolder({ userDataPath })
  } catch (error) {
    console.warn('[wsl] uninstall could not start releasing WSL distro holders:', error)
    clearTimeout(timeout)
    app.exit(1)
    return true
  }
  const stopServers = argv.includes(WSL_SERVER_UNINSTALL_FLAG)
  void releaseWslHoldersForUninstall(holder, stopServers ? userDataPath : undefined).then(
    (code) => {
      clearTimeout(timeout)
      app.exit(code)
    }
  )
  return true
}
