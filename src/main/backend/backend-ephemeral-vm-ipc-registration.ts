import { registerEphemeralVmLifecycleHandlers } from '../ipc/ephemeral-vm/ephemeral-vm-lifecycle-handlers'
import { registerLazyEphemeralVmHandlers } from '../ipc/ephemeral-vm/lazy-ephemeral-vm-handlers'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BackendExposedCoreServices } from './core-runtime'

export function registerBackendEphemeralVmHandlers({
  store,
  runtime,
  services,
  registrar
}: {
  store: Store
  runtime: OrcaRuntimeService
  services: BackendExposedCoreServices
  registrar: IpcHandleRegistrar
}): void {
  registerLazyEphemeralVmHandlers(store, registrar, {
    getPluginService: () => services.plugins?.pluginService ?? undefined,
    // A failed plugin startup must not prevent running project recipes.
    ensurePluginsInitialized: async () =>
      services.plugins?.ensurePluginsInitialized?.().catch(() => null) ?? null
  })
  registerEphemeralVmLifecycleHandlers(runtime, registrar)
}

export async function prepareDesktopWorkspaceVms(store: Store, userDataPath: () => string) {
  const services = await import('../runtime/construction/desktop-workspace-services')
  return {
    workspaceSleepPlatform: services.desktopWorkspaceSleepPlatform(store, userDataPath),
    async wire(runtime: OrcaRuntimeService) {
      // Install sleep holds before terminal restore or SSH startup can dial a sleeping VM.
      services.installDesktopWorkspaceVmWaker(runtime, userDataPath)
      const { wireRecipeWorkspaceRemoval } =
        await import('../ephemeral-vm/recipe-workspace-removal-wiring')
      wireRecipeWorkspaceRemoval(runtime, store, userDataPath)
    }
  }
}
