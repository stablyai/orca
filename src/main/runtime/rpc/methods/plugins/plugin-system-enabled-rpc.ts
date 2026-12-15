import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginService } from '../../../../plugins/plugin-service'
import { isPluginSystemBlockedByTeamPolicy } from '../../../../startup/plugin-startup/idle-plugin-inventory'
import {
  ensurePluginRuntimeForRpc,
  getPluginServiceForRpc,
  getPluginServiceWritesForRpc,
  getPluginSystemToggleForRpc,
  listIdlePluginsForRpc,
  type PluginRuntimeLoaderOptions,
  type PluginSystemToggleForRpc
} from './plugin-rpc-slots'

const POLICY_BLOCKED_ERROR = 'Plugins are disabled by your team policy'
const SUPERSEDED_ERROR = 'Plugin system state changed while applying toggle'

let fallbackToggleRevision = 0

function assertNotPolicyBlocked(enabled: boolean): void {
  if (enabled && isPluginSystemBlockedByTeamPolicy()) {
    throw new Error(POLICY_BLOCKED_ERROR)
  }
}

function resolveToggleController(): PluginSystemToggleForRpc | null {
  const registered = getPluginSystemToggleForRpc()
  if (registered) {
    return registered
  }
  const legacySetter = getPluginServiceWritesForRpc()?.setPluginSystemEnabled
  if (!legacySetter) {
    return null
  }
  return {
    getEnabled: () => getPluginServiceForRpc()?.options.isPluginSystemEnabled() === true,
    setEnabled: legacySetter,
    getRevision: () => fallbackToggleRevision
  }
}

function createToggleTracker(toggle: PluginSystemToggleForRpc): {
  isCurrent: () => boolean
  assertCurrent: (expectedEnabled: boolean) => void
} {
  const expectedStoreRevision = toggle.getRevision()
  const expectedFallbackRevision = fallbackToggleRevision
  const isCurrent = (): boolean =>
    toggle.getRevision() === expectedStoreRevision &&
    fallbackToggleRevision === expectedFallbackRevision
  return {
    isCurrent,
    assertCurrent: (expectedEnabled: boolean) => {
      if (!isCurrent() || toggle.getEnabled() !== expectedEnabled) {
        throw new Error(SUPERSEDED_ERROR)
      }
      assertNotPolicyBlocked(expectedEnabled)
    }
  }
}

async function rollbackColdEnableIfOwner(
  toggle: PluginSystemToggleForRpc,
  tracker: { isCurrent: () => boolean },
  priorEnabled: boolean
): Promise<void> {
  if (priorEnabled || !tracker.isCurrent() || !toggle.getEnabled()) {
    return
  }
  const bound = getPluginServiceForRpc()
  const beforeRollback =
    bound && typeof bound.getLatestRefresh === 'function' ? bound.getLatestRefresh() : null
  fallbackToggleRevision += 1
  toggle.setEnabled(false)
  if (!bound) {
    return
  }
  const afterRollback =
    typeof bound.getLatestRefresh === 'function' ? bound.getLatestRefresh() : null
  await (afterRollback && afterRollback !== beforeRollback ? afterRollback : bound.refresh()).catch(
    () => {}
  )
}

export async function handleSetPluginSystemEnabledRpc(input: {
  enabled: boolean
  requireServiceReady: (options?: PluginRuntimeLoaderOptions) => Promise<PluginService>
  listPlugins: () => Promise<PluginHostListEntry[]>
}): Promise<{ enabled: boolean; plugins: PluginHostListEntry[] }> {
  assertNotPolicyBlocked(input.enabled)
  let toggle = resolveToggleController()
  if (!toggle && !getPluginServiceForRpc()) {
    await ensurePluginRuntimeForRpc({ activatedAtRuntime: input.enabled })
    toggle = resolveToggleController()
  }
  if (!toggle) {
    throw new Error('Turning plugins on or off is not available on this runtime')
  }
  const existingService = getPluginServiceForRpc()
  if (!existingService) {
    const priorEnabled = toggle.getColdEnablePriorEnabled
      ? toggle.getColdEnablePriorEnabled()
      : toggle.getEnabled()
    fallbackToggleRevision += 1
    toggle.setEnabled(input.enabled)
    const tracker = createToggleTracker(toggle)
    if (!input.enabled) {
      const idle = await listIdlePluginsForRpc()
      if (idle !== null) {
        tracker.assertCurrent(false)
        return { enabled: false, plugins: idle }
      }
    }
    try {
      const service = await input.requireServiceReady({ activatedAtRuntime: input.enabled })
      tracker.assertCurrent(input.enabled)
      const initRefresh = typeof service.initialize === 'function' ? service.initialize() : null
      const latestRefresh =
        typeof service.getLatestRefresh === 'function' ? service.getLatestRefresh() : null
      if (initRefresh && latestRefresh && latestRefresh !== initRefresh) {
        await Promise.all([initRefresh, latestRefresh])
      } else if (initRefresh) {
        await initRefresh
      } else if (latestRefresh) {
        await latestRefresh
      } else {
        await service.whenReady()
        await service.refresh()
      }
      tracker.assertCurrent(input.enabled)
      const plugins = await input.listPlugins()
      tracker.assertCurrent(input.enabled)
      return { enabled: input.enabled, plugins }
    } catch (error) {
      if (input.enabled) {
        await rollbackColdEnableIfOwner(toggle, tracker, priorEnabled)
      } else {
        const idle = await listIdlePluginsForRpc()
        if (idle !== null) {
          tracker.assertCurrent(false)
          return { enabled: false, plugins: idle }
        }
      }
      throw error
    }
  }
  const previousRefresh =
    typeof existingService.getLatestRefresh === 'function'
      ? existingService.getLatestRefresh()
      : null
  fallbackToggleRevision += 1
  toggle.setEnabled(input.enabled)
  const tracker = createToggleTracker(toggle)
  const nextRefresh =
    typeof existingService.getLatestRefresh === 'function'
      ? existingService.getLatestRefresh()
      : null
  // Reuse the settings listener's refresh instead of queueing a duplicate discovery pass.
  await (nextRefresh && nextRefresh !== previousRefresh ? nextRefresh : existingService.refresh())
  tracker.assertCurrent(input.enabled)
  const plugins = await input.listPlugins()
  tracker.assertCurrent(input.enabled)
  return { enabled: input.enabled, plugins }
}
