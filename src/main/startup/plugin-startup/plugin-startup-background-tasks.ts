import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginMarketplaceServicesPair } from './lazy-plugin-marketplace-services'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'
import { isUpstreamPluginCatalogSeedEnabled } from '../../../shared/upstream-services'

export function createOfficialMarketplaceSeedRequester(input: {
  core: DesktopCore
  store: Store
  ensureMarketplaceServices: () => Promise<PluginMarketplaceServicesPair>
}): () => void {
  const { core, store, ensureMarketplaceServices } = input
  return (): void => {
    if (
      !isUpstreamPluginCatalogSeedEnabled() ||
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
  syncPluginAutoUpdate: (enabled: boolean) => void
}): {
  onInitialDiscoverySettled: (immediate: boolean) => void
  onInitialDiscoveryFailed: () => void
  onEnabled: () => void
  onUpdatePolicyChanged: () => void
  stopNow: () => void
  dispose: () => void
} {
  let started = false
  let firstEnabledScanId = 1
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopDiscoveryWatch: (() => void) | null = null

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const clearDiscoveryWatch = (): void => {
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

  const hasEnabledInventory = (): boolean => {
    const last = input.pluginService.getCurrentDiscovery()
    return last !== null && last.enabled && last.scanId >= firstEnabledScanId
  }

  const syncAfterEnabledDiscovery = (): void => {
    if (input.core.pluginService !== input.pluginService) {
      return
    }
    if (!input.isAutoUpdateWanted()) {
      stopNow()
      return
    }
    clearTimer()
    if (hasEnabledInventory()) {
      runEnabledSync()
      return
    }
    stopDiscoveryWatch ??= input.pluginService.onDiscoveryCompleted(() => {
      if (hasEnabledInventory()) {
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
    input.syncPluginAutoUpdate(false)
  }

  return {
    onInitialDiscoverySettled: (immediate) => {
      if (
        started ||
        stopDiscoveryWatch !== null ||
        input.core.pluginService !== input.pluginService ||
        !input.isAutoUpdateWanted()
      ) {
        return
      }
      if (!hasEnabledInventory()) {
        syncAfterEnabledDiscovery()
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
        syncAfterEnabledDiscovery()
      }
    },
    onEnabled: () => {
      // Settings and policy listeners enqueue discovery after this callback, even in manual mode.
      firstEnabledScanId = input.pluginService.getLatestEnqueuedScanId() + 1
      syncAfterEnabledDiscovery()
    },
    onUpdatePolicyChanged: syncAfterEnabledDiscovery,
    stopNow,
    dispose: () => {
      clearTimer()
      clearDiscoveryWatch()
    }
  }
}

export function createPluginEffectiveEnablementSync(input: {
  store: Store
  isPackaged: boolean
  requestBundledPluginBootstrap: () => void
  requestOfficialMarketplaceSeed: () => void
  refreshKillList: () => void
  syncKillListPeriodicRefresh: (enabled: boolean) => void
  autoUpdateStartup: Pick<
    ReturnType<typeof createPluginAutoUpdateStartupController>,
    'onEnabled' | 'onUpdatePolicyChanged' | 'stopNow'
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
        input.autoUpdateStartup.onEnabled()
        input.requestBundledPluginBootstrap()
        input.requestOfficialMarketplaceSeed()
        if (input.isPackaged) {
          input.refreshKillList()
          input.syncKillListPeriodicRefresh(true)
        }
      } else if (policyUpdate) {
        input.autoUpdateStartup.onUpdatePolicyChanged()
      }
    }
  }
}
