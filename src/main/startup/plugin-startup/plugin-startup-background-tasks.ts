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
  isAutoUpdateWanted: () => boolean
  syncPluginAutoUpdate: (runNow: boolean) => void
}): {
  onInitialDiscoverySettled: (immediate: boolean) => void
  onInitialDiscoveryFailed: () => void
  syncAfterEnabledDiscovery: (minEnabledGeneration: number) => void
  stopNow: () => void
  dispose: () => void
} {
  let started = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingMinEnabledGeneration: number | null = null
  let stopDiscoveryWatch: (() => void) | null = null

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const clearDiscoveryWatch = (): void => {
    pendingMinEnabledGeneration = null
    stopDiscoveryWatch?.()
    stopDiscoveryWatch = null
  }

  const runEnabledSync = (): void => {
    if (input.core.pluginService !== input.pluginService || !input.isAutoUpdateWanted()) {
      return
    }
    started = true
    clearTimer()
    clearDiscoveryWatch()
    input.syncPluginAutoUpdate(true)
  }

  const syncAfterEnabledDiscovery = (minEnabledGeneration: number): void => {
    if (input.core.pluginService !== input.pluginService) {
      return
    }
    if (!input.isAutoUpdateWanted()) {
      stopNow()
      return
    }
    clearTimer()
    if (input.pluginService.getEnabledDiscoveryGeneration() > minEnabledGeneration) {
      runEnabledSync()
      return
    }
    pendingMinEnabledGeneration =
      pendingMinEnabledGeneration === null
        ? minEnabledGeneration
        : Math.max(pendingMinEnabledGeneration, minEnabledGeneration)
    stopDiscoveryWatch ??= input.pluginService.onDiscoveryCompleted(({ generation, enabled }) => {
      if (
        enabled &&
        pendingMinEnabledGeneration !== null &&
        generation > pendingMinEnabledGeneration
      ) {
        runEnabledSync()
      }
    })
  }

  const stopNow = (): void => {
    if (input.core.pluginService !== input.pluginService) {
      return
    }
    started = true
    clearTimer()
    clearDiscoveryWatch()
    input.syncPluginAutoUpdate(true)
  }

  return {
    onInitialDiscoverySettled: (immediate) => {
      if (
        started ||
        pendingMinEnabledGeneration !== null ||
        input.core.pluginService !== input.pluginService ||
        !input.isAutoUpdateWanted()
      ) {
        return
      }
      if (input.pluginService.getEnabledDiscoveryGeneration() === 0) {
        syncAfterEnabledDiscovery(0)
        return
      }
      if (immediate) {
        runEnabledSync()
        return
      }
      timer ??= setTimeout(() => {
        timer = null
        runEnabledSync()
      }, input.delayMs)
      timer.unref?.()
    },
    onInitialDiscoveryFailed: () => {
      if (!started && input.isAutoUpdateWanted()) {
        syncAfterEnabledDiscovery(0)
      }
    },
    syncAfterEnabledDiscovery,
    stopNow,
    dispose: () => {
      clearTimer()
      clearDiscoveryWatch()
    }
  }
}

export function createPluginEffectiveEnablementSync(input: {
  store: Store
  pluginService: PluginService
  isPackaged: boolean
  isAutoUpdateOn: () => boolean
  requestBundledPluginBootstrap: () => void
  requestOfficialMarketplaceSeed: () => void
  refreshKillList: () => void
  syncKillListPeriodicRefresh: (enabled: boolean) => void
  autoUpdateStartup: Pick<
    ReturnType<typeof createPluginAutoUpdateStartupController>,
    'syncAfterEnabledDiscovery' | 'stopNow'
  >
}): { sync: (policyUpdate?: boolean) => void; resetBaseline: (allowed: boolean) => void } {
  let wasEffectivelyEnabled = isPluginSystemEffectivelyEnabled(input.store.getSettings())
  return {
    resetBaseline: (allowed) => {
      wasEffectivelyEnabled = allowed
    },
    sync: (policyUpdate = false) => {
      const allowed = isPluginSystemEffectivelyEnabled(input.store.getSettings())
      const becameEnabled = !wasEffectivelyEnabled && allowed
      const changed = allowed !== wasEffectivelyEnabled
      wasEffectivelyEnabled = allowed
      if (!allowed) {
        if (input.isPackaged && changed) {
          input.syncKillListPeriodicRefresh(false)
        }
        if (changed || policyUpdate) {
          input.autoUpdateStartup.stopNow()
        }
        return
      }
      if (becameEnabled) {
        input.requestBundledPluginBootstrap()
        input.requestOfficialMarketplaceSeed()
        if (input.isPackaged) {
          input.refreshKillList()
          input.syncKillListPeriodicRefresh(true)
        }
        input.autoUpdateStartup.syncAfterEnabledDiscovery(
          input.pluginService.getEnabledDiscoveryGeneration()
        )
      } else if (policyUpdate) {
        if (input.isAutoUpdateOn()) {
          input.autoUpdateStartup.syncAfterEnabledDiscovery(0)
        } else {
          input.autoUpdateStartup.stopNow()
        }
      }
    }
  }
}
