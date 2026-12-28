import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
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

type ToggleResult = RpcResultByMethod['plugins.setSystemEnabled']
type PendingToggleOperation = {
  enabled: boolean
  owner: PluginSystemToggleForRpc['setEnabled']
  isCurrent: () => boolean
  promise: Promise<ToggleResult>
}

let fallbackToggleRevision = 0
let activeToggleOperation: PendingToggleOperation | null = null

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
      assertNotPolicyBlocked(expectedEnabled)
      if (!isCurrent() || toggle.getEnabled() !== expectedEnabled) {
        throw new Error(SUPERSEDED_ERROR)
      }
    }
  }
}

function refreshAfterSettingsChange(
  service: PluginService,
  previousRefresh: Promise<void> | null
): Promise<void> {
  const nextRefresh = service.getLatestRefresh?.()
  return nextRefresh && nextRefresh !== previousRefresh ? nextRefresh : service.refresh()
}

async function rollbackEnableIfOwner(
  toggle: PluginSystemToggleForRpc,
  tracker: { isCurrent: () => boolean },
  priorEnabled: boolean,
  failedRefresh: Promise<void> | null
): Promise<void> {
  if (priorEnabled) {
    return
  }
  const bound = getPluginServiceForRpc()
  if (!toggle.getEnabled()) {
    // Background rollback may already have queued the disabled scan.
    if (bound) {
      await refreshAfterSettingsChange(bound, failedRefresh).catch(() => {})
    }
    return
  }
  if (!tracker.isCurrent()) {
    return
  }
  const beforeRollback = bound?.getLatestRefresh?.() ?? null
  fallbackToggleRevision += 1
  toggle.setEnabled(false)
  if (bound) {
    await refreshAfterSettingsChange(bound, beforeRollback).catch(() => {})
  }
}

export async function handleSetPluginSystemEnabledRpc(input: {
  enabled: boolean
  requireServiceReady: (options?: PluginRuntimeLoaderOptions) => Promise<PluginService>
  listPlugins: () => Promise<PluginHostListEntry[]>
}): Promise<ToggleResult> {
  assertNotPolicyBlocked(input.enabled)
  let toggle = resolveToggleController()
  if (!toggle && !getPluginServiceForRpc()) {
    await ensurePluginRuntimeForRpc({ activatedAtRuntime: input.enabled })
    toggle = resolveToggleController()
  }
  if (!toggle) {
    throw new Error('Turning plugins on or off is not available on this runtime')
  }
  const { enabled } = input
  const wasEnabled = toggle.getEnabled()
  if (
    wasEnabled === enabled &&
    activeToggleOperation?.enabled === enabled &&
    activeToggleOperation.owner === toggle.setEnabled &&
    activeToggleOperation.isCurrent()
  ) {
    return activeToggleOperation.promise
  }

  const existingService = getPluginServiceForRpc()
  const joiningColdEnable = enabled && wasEnabled && toggle.isColdEnablePending?.()
  const priorEnabled = toggle.getColdEnablePriorEnabled?.() ?? wasEnabled
  const warmService = joiningColdEnable ? null : existingService
  const previousRefresh = warmService?.getLatestRefresh?.() ?? null
  if (wasEnabled !== enabled) {
    fallbackToggleRevision += 1
    toggle.setEnabled(enabled)
  }
  const tracker = createToggleTracker(toggle)

  const settle = async (): Promise<ToggleResult> => {
    let initialRefresh: Promise<void> | null = null
    let refreshPending = true
    if (!warmService && !enabled) {
      const idle = await listIdlePluginsForRpc()
      if (idle !== null) {
        tracker.assertCurrent(false)
        return { enabled, plugins: idle }
      }
    }
    try {
      if (warmService) {
        initialRefresh = refreshAfterSettingsChange(warmService, previousRefresh)
      } else {
        const service =
          existingService ?? (await input.requireServiceReady({ activatedAtRuntime: enabled }))
        // Later policy scans do not own this enable's rollback.
        initialRefresh =
          service.initialize?.() ??
          service.getLatestRefresh?.() ??
          service.whenReady().then(() => service.refresh())
      }
      await initialRefresh
      tracker.assertCurrent(enabled)
      refreshPending = false
      const plugins = await input.listPlugins()
      tracker.assertCurrent(enabled)
      return { enabled, plugins }
    } catch (error) {
      if (enabled && (refreshPending || isPluginSystemBlockedByTeamPolicy())) {
        await rollbackEnableIfOwner(toggle, tracker, priorEnabled, initialRefresh)
      } else if (!enabled && !warmService && refreshPending) {
        const idle = await listIdlePluginsForRpc()
        if (idle !== null) {
          tracker.assertCurrent(false)
          return { enabled, plugins: idle }
        }
      }
      throw error
    }
  }

  const operation = {
    enabled,
    owner: toggle.setEnabled,
    isCurrent: tracker.isCurrent,
    promise: toggle.flushPluginSettings
      ? settle().then(async (result) => {
          await toggle.flushPluginSettings?.()
          tracker.assertCurrent(enabled)
          return result
        })
      : settle()
  }
  activeToggleOperation = operation
  try {
    return await operation.promise
  } finally {
    if (activeToggleOperation === operation) {
      activeToggleOperation = null
    }
  }
}
