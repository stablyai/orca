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
