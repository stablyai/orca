import { app } from 'electron'
import { pluginHostVersion } from '../../../shared/plugins/installation/plugin-host-version'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import { approveBundledPluginsFromStore } from '../../plugins/bootstrap/plugin-bundled-approval'
import { PluginBundledBootstrapCoordinator } from '../../plugins/bootstrap/plugin-bundled-bootstrap-coordinator'
import type { clearRemovedPluginSettings } from '../../plugins/installation/plugin-removal-settings'
import type { clearPluginFrameStorage } from '../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'
import type { markPendingPluginFrameClear } from '../../plugins/panels/guest-isolation/plugin-frame-storage-cleanup'
import type { PluginService } from '../../plugins/plugin-service'
import { findTeamPluginBlock } from '../../plugins/installation/plugin-team-install-policy'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'

/** Defers loading bundled-plugin retirement helpers while keeping startup bootstrap in the plugin-startup chunk. */
export function createLazyBundledPluginBootstrapRequester(
  core: DesktopCore,
  store: Store,
  pluginService: PluginService,
  bundledPluginRoot: string
): () => void {
  type RetirementHelpers = {
    clearRemovedPluginSettings: typeof clearRemovedPluginSettings
    clearPluginFrameStorage: typeof clearPluginFrameStorage
    markPendingPluginFrameClear: typeof markPendingPluginFrameClear
  }
  let retirementHelpers: RetirementHelpers | null = null
  const loadRetirementHelpers = async (): Promise<RetirementHelpers> => {
    if (!retirementHelpers) {
      const [
        { clearRemovedPluginSettings },
        { clearPluginFrameStorage },
        { markPendingPluginFrameClear }
      ] = await Promise.all([
        import('../../plugins/installation/plugin-removal-settings'),
        import('../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'),
        import('../../plugins/panels/guest-isolation/plugin-frame-storage-cleanup')
      ])
      retirementHelpers = {
        clearRemovedPluginSettings,
        clearPluginFrameStorage,
        markPendingPluginFrameClear
      }
    }
    return retirementHelpers
  }

  let coordinator: PluginBundledBootstrapCoordinator | null = null
  const getCoordinator = (): PluginBundledBootstrapCoordinator =>
    (coordinator ??= new PluginBundledBootstrapCoordinator({
      root: bundledPluginRoot,
      userDataPath: app.getPath('userData'),
      hostVersion: pluginHostVersion(app.getVersion()),
      isEnabled: () => isPluginSystemEffectivelyEnabled(store.getSettings()),
      blockedPluginReason: (pluginKey) => findTeamPluginBlock(pluginKey)?.reason ?? null,
      // Load both retirement helpers and persist pending-clear marker before removal starts.
      beforeRetire: async (pluginKey) => {
        const helpers = await loadRetirementHelpers()
        await helpers.markPendingPluginFrameClear(app.getPath('userData'), pluginKey)
        helpers.clearRemovedPluginSettings(store, pluginKey)
      },
      afterRetire: async (pluginKey) => {
        const helpers = retirementHelpers ?? (await loadRetirementHelpers())
        await helpers.clearPluginFrameStorage(pluginKey)
      },
      refreshPlugins: () => core.pluginService?.refresh() ?? Promise.resolve(),
      approveContentPlugins: (pluginKeys) =>
        approveBundledPluginsFromStore(store, pluginService, pluginKeys)
    }))

  return (): void => {
    if (!isPluginSystemEffectivelyEnabled(store.getSettings())) {
      return
    }
    void getCoordinator()
      .request()
      .then((result) => {
        for (const failure of result?.errors ?? []) {
          console.warn(`[plugins] failed to publish bundled ${failure.pluginKey}:`, failure.error)
        }
      })
      .catch((error) => console.warn('[plugins] failed to bootstrap bundled plugins:', error))
  }
}
