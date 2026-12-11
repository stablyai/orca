import { net } from 'electron'
import { configureRemoteServerUpdater } from '../runtime/hosts/management/remote-server-updater'
import { loadUpdaterService } from '../updater/updater-service-slot'

export function configureMainRemoteServerUpdater(isServeMode: boolean): void {
  configureRemoteServerUpdater(
    {
      getSnapshot: async (runtimeId) =>
        (await loadUpdaterService()).getRemoteServerUpdaterSnapshot(runtimeId),
      check: async (runtimeId, options) =>
        (await loadUpdaterService()).checkForRemoteServerUpdate(runtimeId, options),
      download: async (runtimeId) =>
        (await loadUpdaterService()).downloadRemoteServerUpdate(runtimeId),
      install: async (runtimeId, options) =>
        (await loadUpdaterService()).installRemoteServerUpdate(runtimeId, options)
    },
    isServeMode ? 'unsupported-headless-serve' : 'interactive',
    true,
    (input, init) => net.fetch(input, init)
  )
}
