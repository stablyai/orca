import { homedir } from 'node:os'
import { app } from 'electron'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { ElectronAppEnvironment } from '../../host/electron-app-environment'
import { ensureWindowsAppDataPath } from '../windows-startup/windows-app-data-path'

/** The NSIS uninstaller's flag (config/nsis/orca-installer-hooks.nsh); keep the two in sync. */
export const AGENT_HOOKS_UNINSTALL_FLAG = '--orca-uninstall-remove-agent-hooks'

// Uninstall must finish even if an agent's config never answers.
const UNINSTALL_HOOK_REMOVAL_TIMEOUT_MS = 30_000

type UninstallRemovalStatus = {
  agent: string
  state: AgentHookInstallStatus['state']
  detail: string | null
  /** Managed hooks or plugin files could not be proven gone, so owned dirs must stay. */
  stillPresent: boolean
}

// OpenCode and Pi load Orca's plugin files, outside the hook registry.
function pluginRemovalStatuses(
  removals: readonly { agent: string; error: string | null }[]
): UninstallRemovalStatus[] {
  return removals.map((removal) => ({
    agent: removal.agent,
    state: removal.error ? 'error' : 'not_installed',
    detail: removal.error,
    stillPresent: removal.error !== null
  }))
}

function managedRemovalStatuses(
  statuses: readonly AgentHookInstallStatus[]
): UninstallRemovalStatus[] {
  return statuses.map((status) => ({
    agent: status.agent,
    state: status.state,
    detail: status.detail,
    stillPresent: status.managedHooksPresent
  }))
}

/** Exit code 0 only when every agent's managed hooks were removed or never there and owned dirs are gone. */
export async function removeAgentHooksForUninstall(
  removeHooks: () => Promise<readonly UninstallRemovalStatus[]>,
  removeOwnedDirs?: () => Promise<void>,
  findOtherInstall?: () => Promise<string | null>,
  isSameInstallRunning?: () => Promise<boolean>
): Promise<number> {
  let statuses: readonly UninstallRemovalStatus[]
  try {
    statuses = await removeHooks()
  } catch (error) {
    console.warn('[agent-hooks] uninstall could not remove managed agent hooks:', error)
    return 1
  }
  // Fail closed: an error, or hooks/plugin files not proven gone, keeps the owned dirs.
  const failed = statuses.filter((status) => status.state === 'error' || status.stillPresent)
  for (const status of failed) {
    console.warn(
      `[agent-hooks] uninstall left ${status.agent} hooks: ${status.detail ?? 'still present'}`
    )
  }
  if (failed.length > 0) {
    return 1
  }
  // NSIS gates last-install before launching this, but direct invocation of the flag bypasses
  // it, so re-check before deleting dirs another install still uses; a failed or inconclusive
  // check keeps them. Registration stripping above stays as-is (base behavior, recoverable).
  // Residual: the identity probe only covers the default install dirs, so a registration at a
  // custom location is not seen here; the NSIS path's registry gate remains authoritative.
  if (findOtherInstall) {
    let otherInstall: string | null
    try {
      otherInstall = await findOtherInstall()
    } catch (error) {
      console.warn('[agent-hooks] uninstall could not verify no other install remains:', error)
      return 1
    }
    if (otherInstall !== null) {
      console.warn(
        `[agent-hooks] uninstall kept agent-hook dirs: another install remains (${otherInstall})`
      )
      return 1
    }
  }
  // The probe above excludes this install, so a direct invocation could still race a live
  // instance of it sharing this profile; an inconclusive check keeps the dirs too.
  if (isSameInstallRunning) {
    let sameInstallRunning: boolean
    try {
      sameInstallRunning = await isSameInstallRunning()
    } catch (error) {
      console.warn('[agent-hooks] uninstall could not verify this install is stopped:', error)
      return 1
    }
    if (sameInstallRunning) {
      console.warn('[agent-hooks] uninstall kept agent-hook dirs: this install is still running')
      return 1
    }
  }
  try {
    await removeOwnedDirs?.()
  } catch (error) {
    console.warn('[agent-hooks] uninstall could not remove Orca-owned agent-hook dirs:', error)
    return 1
  }
  return 0
}

/**
 * Uninstall only: Windows hook entries call the ~/.orca scripts by bare path, so once that folder
 * is removed every agent would fail a hook per event; the last install takes the entries out, then
 * deletes Orca's script and runtime dirs. File edits only; no window or shell.
 */
export function runAgentHooksUninstallPreflight(argv: readonly string[] = process.argv): boolean {
  if (!argv.includes(AGENT_HOOKS_UNINSTALL_FLAG)) {
    return false
  }
  // Armed first: nothing below may leave the uninstaller waiting on an error box.
  const timeout = setTimeout(() => app.exit(1), UNINSTALL_HOOK_REMOVAL_TIMEOUT_MS)
  let homeDir: string
  let userDataPath: string
  try {
    process.env.ORCA_BACKGROUND_LAUNCH = '1'
    // The same userData the app's managed runtime homes live under.
    ensureWindowsAppDataPath(app)
    userDataPath = app.getPath('userData')
    homeDir = homedir()
    // Removers read userData through this port (Claude's profile homes); the app's own preflight is skipped.
    setAppEnvironment(new ElectronAppEnvironment())
  } catch (error) {
    console.warn('[agent-hooks] uninstall could not start removing managed agent hooks:', error)
    clearTimeout(timeout)
    app.exit(1)
    return true
  }
  // Loaded only here, so ordinary startup never pays for every agent's hook module.
  void removeAgentHooksForUninstall(
    async () => {
      const [{ removeManagedAgentHooks }, { removePluginHookFiles }] = await Promise.all([
        import('../../agent-hooks/installation/managed-agent-hook-controls'),
        import('../../agent-hooks/installation/opencode-pi-plugin-hook-files')
      ])
      // No launch settings: this runs before the store loads, and no pre-store reader exposes
      // launch settings, so a Hermes home pinned only there (not env/default) is not visited.
      // Documented residual (removal NOT proven complete for that home): its plugin stays
      // enabled but never reaches a live endpoint once the endpoint file in the deleted
      // runtime dir is gone (hermes-managed-plugin-source's _post_to_orca no-ops/swallows).
      return [
        ...managedRemovalStatuses(await removeManagedAgentHooks()),
        ...pluginRemovalStatuses(await removePluginHookFiles())
      ]
    },
    // Runs only after every entry/plugin removal succeeded; the identity re-check keeps the
    // dirs when another install remains, covering direct invocation that bypasses NSIS.
    async () => {
      const { removeOrcaOwnedAgentHookDirs } =
        await import('../../uninstall/orca-uninstall-agent-hook-dirs')
      await removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })
    },
    async () => {
      const { pathExistsStrict, resolveOrcaInstallIdentity } =
        await import('../../uninstall/orca-install-identity')
      // Strict probe: an inconclusive FS error throws instead of reading as "no other
      // install", so the gate above keeps the owned dirs (fail closed).
      const identity = await resolveOrcaInstallIdentity({
        platform: process.platform,
        isPackaged: app.isPackaged,
        exePath: app.getPath('exe'),
        homeDir,
        env: process.env,
        linuxPackageType: null,
        exists: pathExistsStrict
      })
      return identity.otherOrcaBuildName
    },
    // Acquiring the profile's single-instance lock proves no live instance shares this
    // userData (holding it also fences a launch racing the deletion); denial fails closed.
    // Direct call, not the startup helper: uninstall must not honor dev/macOS lock bypasses.
    async () => !app.requestSingleInstanceLock()
  ).then((code) => {
    clearTimeout(timeout)
    app.exit(code)
  })
  return true
}
