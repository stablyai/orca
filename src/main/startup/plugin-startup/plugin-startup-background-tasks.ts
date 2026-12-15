import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginMarketplaceServicesPair } from './lazy-plugin-marketplace-services'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'

export function createOfficialMarketplaceSeedRequester(input: {
  core: DesktopCore
  store: Store
  ensureMarketplaceServices: () => Promise<PluginMarketplaceServicesPair>
}): () => void {
  const { core, store, ensureMarketplaceServices } = input
  return (): void => {
    if (
      !isPluginSystemEffectivelyEnabled(store.getSettings()) ||
      core.ensurePluginMarketplaceServices !== ensureMarketplaceServices
    ) {
      return
    }
    void ensureMarketplaceServices()
      .then(({ marketplace }) => {
        if (
          !isPluginSystemEffectivelyEnabled(store.getSettings()) ||
          core.ensurePluginMarketplaceServices !== ensureMarketplaceServices
        ) {
          return
        }
        void marketplace
          .seedOfficialSource()
          .catch((error) =>
            console.warn('[plugins] failed to configure the official marketplace:', error)
          )
        void marketplace
          .seedCommunitySource()
          .catch((error) =>
            console.warn('[plugins] failed to add the community marketplace:', error)
          )
      })
      .catch((error) =>
        console.warn('[plugins] failed to load plugin marketplace services:', error)
      )
  }
}

export function createPluginAutoUpdateStartupController(input: {
  core: DesktopCore
  pluginService: PluginService
  delayMs: number
  syncPluginAutoUpdate: (runNow: boolean) => void
}): {
  start: (immediate: boolean) => void
  syncNow: () => void
  watchRecovery: () => void
  dispose: () => void
} {
  let started = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopRecovery: (() => void) | null = null
  const clearHandles = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    stopRecovery?.()
    stopRecovery = null
  }
  const syncNow = (): void => {
    if (input.core.pluginService !== input.pluginService) {
      return
    }
    started = true
    clearHandles()
    input.syncPluginAutoUpdate(true)
  }
  const start = (immediate: boolean): void => {
    if (started || input.core.pluginService !== input.pluginService) {
      return
    }
    if (immediate) {
      syncNow()
      return
    }
    timer ??= setTimeout(() => {
      timer = null
      start(true)
    }, input.delayMs)
    timer.unref?.()
  }
  return {
    start,
    syncNow,
    watchRecovery: () => {
      if (started || stopRecovery || input.core.pluginService !== input.pluginService) {
        return
      }
      if (input.pluginService.hasCompletedDiscovery()) {
        start(true)
        return
      }
      stopRecovery = input.pluginService.onDiscoveryCompleted(() => start(true))
    },
    dispose: clearHandles
  }
}
