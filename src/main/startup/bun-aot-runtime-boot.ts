import { app } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import {
  createBunAotRuntimeLifecycleController,
  setBunAotRuntimePrestageHandler
} from '../runtime/bun-aot-runtime-lifecycle'
import {
  BunAotRuntimeManager,
  initializeInstalledBunAotRuntime
} from '../runtime/bun-aot-runtime-manager'

/**
 * Boot half of the experimental Bun AOT runtime: resolve the installed binary, schedule the
 * self-heal download and pruning, and pre-stage on update. It has no IPC or window dependency, so
 * desktop (via registerBunAotRuntimeHandlers) and headless `orca serve` share it.
 * `ready` settles once the installed-binary check ran, so callers can order it before helper spawns.
 * Idempotent: a desktop window opened later in a serve process reuses the first boot, so there is one
 * manager and one self-heal download into the install's fixed tmp path.
 */
type BunAotRuntimeBoot = { manager: BunAotRuntimeManager; ready: Promise<void> }

let started: BunAotRuntimeBoot | null = null

export function resetBunAotRuntimeBootForTests(): void {
  started = null
}

export function startBunAotRuntime(store: Store): BunAotRuntimeBoot {
  if (started) {
    return started
  }
  const userDataPath = app.getPath('userData')
  const appVersion = app.getVersion()
  const manager = new BunAotRuntimeManager(userDataPath, appVersion)
  const lifecycle = createBunAotRuntimeLifecycleController({
    userDataPath,
    appVersion,
    isEnabled: () => store.getSettings().experimentalBunAotRuntime === true,
    manager
  })

  setBunAotRuntimePrestageHandler((nextVersion) => lifecycle.prestageForUpdate(nextVersion))
  app.once('will-quit', () => {
    setBunAotRuntimePrestageHandler(null)
    lifecycle.dispose()
  })

  const ready = initializeInstalledBunAotRuntime({
    enabled: store.getSettings().experimentalBunAotRuntime === true,
    userDataPath,
    appVersion
  })
    .then((binaryPresent) => {
      lifecycle.onBootInitialized(binaryPresent)
    })
    .catch(() => {})
  started = { manager, ready }
  return started
}
