import { render } from '@testing-library/react'
import { vi } from 'vitest'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePluginInstallCountsStore } from '@/store/plugins/installation/plugin-install-counts'
import { PluginsSettingsSection } from '../list/PluginsSettingsSection'

const SOURCE: PluginMarketplaceHostSourceState = {
  id: 'community',
  source: {
    kind: 'git',
    url: 'https://github.com/stablyai/orca-community-plugins.git',
    ref: 'main'
  },
  addedAt: 0,
  marketplace: { name: 'Example', owner: 'example', resolvedCommit: 'a', fetchedAt: 0 },
  stale: false,
  official: false
}

export function makeListing(
  name: string,
  category: string,
  addedAt?: string
): PluginMarketplaceHostListing {
  return {
    marketplaceSourceId: 'community',
    marketplaceName: 'Example',
    marketplaceOwner: 'example',
    marketplaceCommit: 'c'.repeat(40),
    pluginKey: `acme.${name}`,
    source: {
      kind: 'git',
      url: 'https://github.com/stablyai/orca-community-plugins.git',
      ref: 'main'
    },
    description: 'An invented plugin.',
    categories: [category],
    official: false,
    bundled: false,
    name,
    version: '1.0.0',
    addedAt
  }
}

export function makeInstalled(name: string): PluginHostListEntry {
  return {
    pluginKey: `acme.${name}`,
    consentFingerprint: null,
    name,
    version: '1.0.0',
    publisher: 'acme',
    status: 'disabled',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0,
    source: {
      kind: 'marketplace',
      reference: SOURCE.source.url,
      resolvedCommit: null,
      contentHash: 'e'.repeat(64),
      marketplace: { reference: SOURCE.source.url, ref: 'main', resolvedCommit: 'a' }
    }
  }
}

/** Mounts the Plugins page over an invented catalog; `install` lands a plugin as main reports it. */
export function renderPluginsPage({
  listings,
  counts,
  installed = []
}: {
  listings: PluginMarketplaceHostListing[]
  counts: Record<string, number>
  installed?: PluginHostListEntry[]
}): { install: (name: string) => void } {
  let plugins = installed
  const listeners = new Set<() => void>()
  usePluginInstallCountsStore.setState({ counts })
  vi.stubGlobal('api', {
    updater: { getVersion: async () => '9.9.9' },
    plugins: {
      list: async () => plugins,
      refresh: async () => plugins,
      onChanged: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      listMarketplaces: async () => [SOURCE],
      listMarketplacePlugins: async () => listings,
      getInstallCounts: async () => counts,
      onInstallCountsChanged: () => () => {},
      getLogs: async () => [],
      getInstalledManifest: async () => null,
      getRollbackVersion: async () => null,
      previewMarketplacePlugin: async () => {
        throw new Error('No preview in tests')
      }
    }
  })
  render(
    <TooltipProvider>
      <PluginsSettingsSection
        mounted
        settings={{ ...getDefaultSettings('/home/test'), pluginSystemEnabled: true }}
        updateSettings={async () => {}}
        railPage={{ onClose: () => {} }}
      />
    </TooltipProvider>
  )
  return {
    install: (name) => {
      plugins = [...plugins, makeInstalled(name)]
      listeners.forEach((listener) => listener())
    }
  }
}

export function rowNamesIn(group: string): string[] {
  return [
    ...document.querySelectorAll(`[data-plugin-group="${group}"] [data-plugin-row-name]`)
  ].map((name) => name.textContent ?? '')
}
