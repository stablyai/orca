import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginService } from '../../../../plugins/plugin-service'
import {
  ensurePluginRuntimeForRpc,
  getPluginServiceForRpc,
  getPluginServiceWritesForRpc,
  getPluginSystemEnabledForRpc,
  listIdlePluginsForRpc,
  type PluginRuntimeLoaderOptions
} from './plugin-rpc-slots'

export async function handleSetPluginSystemEnabledRpc(input: {
  enabled: boolean
  requireServiceReady: (options?: PluginRuntimeLoaderOptions) => Promise<PluginService>
  listPlugins: () => Promise<PluginHostListEntry[]>
}): Promise<{ enabled: boolean; plugins: PluginHostListEntry[] }> {
  let setSystemEnabled =
    getPluginSystemEnabledForRpc() ?? getPluginServiceWritesForRpc()?.setPluginSystemEnabled
  if (!setSystemEnabled && !getPluginServiceForRpc()) {
    await ensurePluginRuntimeForRpc({ activatedAtRuntime: input.enabled })
    setSystemEnabled =
      getPluginSystemEnabledForRpc() ?? getPluginServiceWritesForRpc()?.setPluginSystemEnabled
  }
  if (!setSystemEnabled) {
    throw new Error('Turning plugins on or off is not available on this runtime')
  }
  const existingService = getPluginServiceForRpc()
  if (!existingService) {
    // Persist the toggle before waking the runtime so initialization runs once in the target state.
    setSystemEnabled(input.enabled)
    if (!input.enabled) {
      const idle = await listIdlePluginsForRpc()
      if (idle !== null) {
        return { enabled: false, plugins: idle }
      }
    }
    const service = await input.requireServiceReady({ activatedAtRuntime: input.enabled })
    const latestRefresh =
      typeof service.getLatestRefresh === 'function' ? service.getLatestRefresh() : null
    if (latestRefresh) {
      await latestRefresh
    } else {
      await service.whenReady()
      await service.refresh()
    }
    return { enabled: input.enabled, plugins: await input.listPlugins() }
  }
  await existingService.whenReady()
  const previousRefresh =
    typeof existingService.getLatestRefresh === 'function'
      ? existingService.getLatestRefresh()
      : null
  setSystemEnabled(input.enabled)
  const nextRefresh =
    typeof existingService.getLatestRefresh === 'function'
      ? existingService.getLatestRefresh()
      : null
  // Reuse the settings listener's refresh instead of queueing a duplicate discovery pass.
  await (nextRefresh && nextRefresh !== previousRefresh ? nextRefresh : existingService.refresh())
  return { enabled: input.enabled, plugins: await input.listPlugins() }
}
