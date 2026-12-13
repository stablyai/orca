// Orca Cloud handlers on the ephemeral-VM runtime records: SSH (orca ssh, Remote-SSH), the delete
// preflight, and sleeping a sandbox whose create is held. Registered by the runtime handlers.
import { app, ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { listEphemeralVmRuntimes } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { suspendEphemeralVmRuntime } from '../ephemeral-vm/runtime-service'
import { getRuntimeRecipeContext } from '../ipc/ephemeral-vm/ephemeral-vm-recipe-context'
import { installCloudSsh } from '../cloud-ssh/cloud-ssh-main'
import { cloudSandboxIdForEnvironment } from './hosted-remote-desktop'
import { preflightCloudWorkspaceDelete, type CloudDeletePreflight } from './cloud-delete-preflight'
import { probeCloudServer } from './cloud-server-probe'
import { getHostedSandboxControlPlaneClient } from './hosted-sandbox-install'

export function registerEphemeralVmCloudRuntimeHandlers(store: Store): void {
  installCloudSsh(store)
  ipcMain.removeHandler('ephemeralVm:suspendRuntime')
  ipcMain.removeHandler('ephemeralVm:preflightCloudDelete')

  ipcMain.handle(
    'ephemeralVm:preflightCloudDelete',
    (_event, args: { runtimeEnvironmentId: string }): Promise<CloudDeletePreflight> =>
      preflightCloudWorkspaceDelete(
        cloudSandboxIdForEnvironment(
          app.getPath('userData'),
          String(args?.runtimeEnvironmentId ?? '')
        ),
        getHostedSandboxControlPlaneClient(),
        () => probeCloudServer(app.getPath('userData'), String(args?.runtimeEnvironmentId ?? ''))
      )
  )

  // A create blocked on a failed environment check holds a sandbox no workspace owns yet, so the
  // window's idle sleep never sees it. The build sheet sleeps it after a few unused minutes.
  ipcMain.handle(
    'ephemeralVm:suspendRuntime',
    async (_event, args: { runtimeId: string }): Promise<{ ok: boolean; error?: string }> => {
      const userDataPath = app.getPath('userData')
      const runtimeId = String(args?.runtimeId ?? '')
      const runtime = listEphemeralVmRuntimes(userDataPath).find((entry) => entry.id === runtimeId)
      if (!runtime || runtime.workspaceId || runtime.recipe?.provider !== 'orca-cloud') {
        return { ok: false, error: 'Not a sandbox waiting on its create.' }
      }
      try {
        const context = await getRuntimeRecipeContext(store, userDataPath, runtimeId)
        const result = await suspendEphemeralVmRuntime({
          userDataPath,
          repoPath: context.repoPath,
          recipe: context.recipe,
          runtimeId
        })
        return result.ok ? { ok: true } : { ok: false, error: result.error }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  )
}
