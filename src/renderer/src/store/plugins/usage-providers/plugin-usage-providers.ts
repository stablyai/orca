import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { pluginUsageProviderToRateLimits } from '#shared/agent-usage/rate-limits/plugin-usage-provider-rate-limits'
import type { PluginUsageProviderOverrides } from '#shared/plugins/contributions/plugin-usage-provider-state'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import type { Translate } from '@/i18n/use-translate'
import {
  ensurePluginPanelsLoaded,
  fromPlugin,
  installedPluginDisplayNames,
  isLivePlugin,
  usePluginPanelsStore,
  type ActivePluginCommand
} from '../catalog/plugin-contribution-catalog'

/** A usage provider of an enabled plugin, projected into native `ProviderRateLimits`. */
export type ActivePluginUsageProvider = {
  key: string
  rateLimits: ProviderRateLimits
  refreshCommand: ActivePluginCommand | null
}

/** Mirrors main's snapshot of `usageProvider.update` readings. */
export const usePluginUsageProvidersStore = create<{ overrides: PluginUsageProviderOverrides }>(
  () => ({
    overrides: {}
  })
)

let watching = false

function watchPluginUsageProviders(): void {
  const plugins = window.api?.plugins
  if (watching || !plugins?.usageProvidersState || !plugins.onUsageProvidersChanged) {
    return
  }
  watching = true
  plugins.onUsageProvidersChanged((overrides) =>
    usePluginUsageProvidersStore.setState({ overrides })
  )
  void plugins
    .usageProvidersState()
    .then((overrides) => usePluginUsageProvidersStore.setState({ overrides }))
    // Why ignored: an older host has no runtime readings; providers keep their initial state.
    .catch(() => undefined)
}

export function collectPluginUsageProviders(
  plugins: readonly PluginHostListEntry[],
  overrides: PluginUsageProviderOverrides,
  t?: Translate
): ActivePluginUsageProvider[] {
  let names: ReadonlyMap<string, string> | undefined
  const collected = plugins.filter(isLivePlugin).flatMap((plugin) =>
    (plugin.usageProviders ?? []).flatMap((declared) => {
      const pluginNames = (names ??= installedPluginDisplayNames(plugins, t))
      const pluginName = pluginNames.get(plugin.pluginKey) ?? plugin.name
      const patch = overrides[plugin.pluginKey]?.[declared.id]
      const rateLimits = pluginUsageProviderToRateLimits({
        pluginKey: plugin.pluginKey,
        pluginName,
        declared,
        patch
      })
      if (!rateLimits) {
        return []
      }
      const command = declared.refreshCommand
        ? plugin.commands.find((candidate) => candidate.id === declared.refreshCommand)
        : undefined
      return [
        {
          key: `${plugin.pluginKey}/${declared.id}`,
          rateLimits,
          refreshCommand: command ? fromPlugin(plugin, command, pluginNames) : null
        }
      ]
    })
  )
  // Avoid duplicate rows if two enabled plugins both expose the same provider id.
  const byProviderId = new Map<string, ActivePluginUsageProvider>()
  const rank = (status: ProviderRateLimits['status']): number =>
    status === 'ok' ? 3 : status === 'fetching' ? 2 : status === 'unavailable' ? 1 : 0
  for (const entry of collected) {
    const providerId = entry.rateLimits.pluginProvider?.providerId.toLowerCase() ?? entry.key
    const existing = byProviderId.get(providerId)
    if (!existing || rank(entry.rateLimits.status) > rank(existing.rateLimits.status)) {
      byProviderId.set(providerId, entry)
    }
  }
  return [...byProviderId.values()]
}

export function usePluginUsageProviders(): ActivePluginUsageProvider[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const overrides = usePluginUsageProvidersStore((state) => state.overrides)
  useEffect(() => {
    ensurePluginPanelsLoaded()
    watchPluginUsageProviders()
  }, [])
  return useMemo(() => collectPluginUsageProviders(plugins, overrides), [plugins, overrides])
}
