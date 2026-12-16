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

type ToggleResult = { enabled: boolean; plugins: PluginHostListEntry[] }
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

async function rollbackColdEnableIfOwner(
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
  const previousRefresh = joiningColdEnable ? null : (existingService?.getLatestRefresh?.() ?? null)
  if (wasEnabled !== enabled) {
    fallbackToggleRevision += 1
    toggle.setEnabled(enabled)
  }
  const tracker = createToggleTracker(toggle)

  const settle = async (): Promise<ToggleResult> => {
    let initialRefresh: Promise<void> | null = null
    if (existingService && !joiningColdEnable) {
      await refreshAfterSettingsChange(existingService, previousRefresh)
      tracker.assertCurrent(enabled)
    } else {
      if (!enabled) {
        const idle = await listIdlePluginsForRpc()
        if (idle !== null) {
          tracker.assertCurrent(false)
          return { enabled, plugins: idle }
        }
      }
      try {
        const service =
          existingService ?? (await input.requireServiceReady({ activatedAtRuntime: enabled }))
        // Later policy scans do not own this enable's rollback.
        initialRefresh =
          service.initialize?.() ??
          service.getLatestRefresh?.() ??
          service.whenReady().then(() => service.refresh())
        await initialRefresh
        tracker.assertCurrent(enabled)
      } catch (error) {
        if (enabled) {
          await rollbackColdEnableIfOwner(toggle, tracker, priorEnabled, initialRefresh)
        } else {
          const idle = await listIdlePluginsForRpc()
          if (idle !== null) {
            tracker.assertCurrent(false)
            return { enabled, plugins: idle }
          }
        }
        throw error
      }
    }
    const plugins = await input.listPlugins()
    if (enabled && initialRefresh && isPluginSystemBlockedByTeamPolicy()) {
      await rollbackColdEnableIfOwner(toggle, tracker, priorEnabled, initialRefresh)
      throw new Error(POLICY_BLOCKED_ERROR)
    }
    tracker.assertCurrent(enabled)
    return { enabled, plugins }
  }

  const operation = {
    enabled,
    owner: toggle.setEnabled,
    isCurrent: tracker.isCurrent,
    promise: settle()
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
