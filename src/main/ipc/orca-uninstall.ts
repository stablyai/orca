import { once } from 'node:events'
import { homedir } from 'node:os'
import { app, ipcMain, shell } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { spawnDetachedWithoutInheritance } from '@orca/process-host/isolated-detached-spawn'
import {
  ORCA_UNINSTALL_STEPS,
  type OrcaUninstallFinishAction,
  type OrcaUninstallPlan,
  type OrcaUninstallRunStepArgs
} from '../../shared/uninstall/orca-uninstall-types'
import { getClaudeAgentViewService } from '../claude/agent-view/agent-view-service'
import type { Store } from '../persistence/loading-store/store'
import { getLinuxRootPackageType } from '../updater/linux-package/linux-update-package-type'
import {
  findWindowsUninstaller,
  resolveOrcaInstallIdentity
} from '../uninstall/orca-install-identity'
import {
  buildOrcaUninstallPlan,
  runOrcaUninstallStep,
  type OrcaUninstallHost
} from '../uninstall/orca-uninstall-cleanup'
import {
  listOrcaUninstallSshHosts,
  removeOrcaUninstallSshHostHooks
} from '../uninstall/orca-uninstall-ssh-hosts'
import { stopTerminalDaemonsForUninstall } from '../daemon/providers/lifecycle/daemon-uninstall-shutdown'
import { cancelDeferredDaemonProviderInit } from '../daemon/providers/lifecycle/daemon-provider-state'
import { isLocalTerminalDaemonLive } from '../daemon/launch/local-terminal-daemon-stop'
import { readLocalCliInstallStatus, removeLocalCliRegistration } from './cli'

async function createHost(store: Store): Promise<OrcaUninstallHost> {
  const userDataPath = app.getPath('userData')
  return {
    platform: process.platform,
    homeDir: homedir(),
    userDataPath,
    uid: process.getuid?.() ?? 0,
    identity: await resolveOrcaInstallIdentity({
      platform: process.platform,
      isPackaged: app.isPackaged,
      exePath: app.getPath('exe'),
      homeDir: homedir(),
      env: process.env,
      linuxPackageType: process.platform === 'linux' ? getLinuxRootPackageType() : null
    }),
    disableAgentStatusHooks: async () => {
      await store.updateSettingsAndFlush(
        { agentStatusHooksEnabled: false },
        { notifyListeners: true }
      )
      // Settle the agent-view disable so it can't rewrite the marker after cleanup deletes it.
      await getClaudeAgentViewService().reconcile(store.getSettings())
    },
    launchSettings: store.getSettings(),
    getCliStatus: readLocalCliInstallStatus,
    removeCli: removeLocalCliRegistration,
    listHosts: () => listOrcaUninstallSshHosts(userDataPath),
    removeHostHooks: (hostId) => removeOrcaUninstallSshHostHooks(userDataPath, hostId),
    isTerminalDaemonLive: () => isLocalTerminalDaemonLive(userDataPath),
    stopTerminalDaemon: () => stopTerminalDaemonsForUninstall(userDataPath),
    fenceDeferredTerminalDaemon: () => cancelDeferredDaemonProviderInit('shutdown-kill')
  }
}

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

export function registerOrcaUninstallHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Steps update the plan the renderer last read, so retries keep earlier results.
  let current: OrcaUninstallPlan | null = null

  ipc.handle('orcaUninstall:getPlan', async (): Promise<OrcaUninstallPlan> => {
    current = await buildOrcaUninstallPlan(await createHost(store))
    return current
  })

  ipc.handle(
    'orcaUninstall:runStep',
    async (_event, args: OrcaUninstallRunStepArgs): Promise<OrcaUninstallPlan> => {
      if (!ORCA_UNINSTALL_STEPS.includes(args?.step)) {
        throw new Error(`Unknown uninstall step: ${String(args?.step)}`)
      }
      const only = Array.isArray(args.only)
        ? args.only.filter((id): id is string => typeof id === 'string')
        : undefined
      // Committed removal fences deferred first-demand daemon launches from other windows/automation.
      await cancelDeferredDaemonProviderInit('shutdown-kill')
      const host = await createHost(store)
      current = await runOrcaUninstallStep(
        current ?? (await buildOrcaUninstallPlan(host)),
        args.step,
        host,
        only
      )
      return current
    }
  )

  ipc.handle(
    'orcaUninstall:finish',
    async (_event, action: OrcaUninstallFinishAction): Promise<void> => {
      const appPath = current?.appPath ?? (await createHost(store)).identity.appPath
      if (action === 'reveal-app') {
        if (appPath) {
          shell.showItemInFolder(appPath)
        }
        return
      }
      if (action === 'open-windows-uninstaller' || action === 'quit') {
        const userDataPath = app.getPath('userData')
        await cancelDeferredDaemonProviderInit('shutdown-kill')
        if (await isLocalTerminalDaemonLive(userDataPath).catch(() => false)) {
          await stopTerminalDaemonsForUninstall(userDataPath)
        }
        if (action === 'open-windows-uninstaller') {
          await openWindowsUninstaller(appPath)
        }
        app.quit()
      }
    }
  )
}
