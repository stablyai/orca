// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing
} from '../../../../../preload/api/plugins/plugin-host-api'
import { pluginManifestSchema } from '../../../../../shared/plugins/manifest/plugin-manifest'
import { pluginListEntryFromListing } from '../list/plugin-list-entries'
import { usePluginPageModel } from '../state/use-plugin-page-model'
import { usePluginPageAction } from './PluginPageAction'

const listing: PluginMarketplaceHostListing = {
  marketplaceSourceId: 'community',
  marketplaceName: 'Community',
  marketplaceOwner: 'stablyai',
  marketplaceCommit: 'c',
  pluginKey: 'acme.routes',
  source: { kind: 'git', url: 'https://github.com/acme/routes.git', ref: 'main' },
  categories: [],
  official: false,
  bundled: false
}
const entry = pluginListEntryFromListing(listing, ['community'], listing.source.url)
const preview: PluginMarketplaceHostInstallPreview = {
  ...listing,
  resolvedCommit: 'd'.repeat(40),
  contentHash: 'e'.repeat(64),
  consentFingerprint: 'reviewed',
  manifest: pluginManifestSchema.parse({
    manifestVersion: 2,
    execution: 'declarative',
    id: 'routes',
    publisher: 'acme',
    name: 'Routes',
    version: '1.0.0',
    engines: { orca: '>=1.4.324' },
    capabilities: [],
    contributes: {
      linkRoutes: [{ hostname: '*.example.com', destination: 'orca-browser' }]
    }
  })
}
const fetchPreview = async () => ({ ok: true as const, preview })

function Page(): React.JSX.Element {
  const model = usePluginPageModel({
    entry,
    fetchPreview,
    refreshing: false,
    reloadCatalog: async () => null
  })
  const action = usePluginPageAction({
    entry,
    name: 'Routes',
    model,
    unavailable: false,
    busy: false,
    install: { phaseOf: () => null, install: async () => undefined, dismiss: () => undefined },
    onConsent: async () => undefined
  })
  return (
    <>
      <header>{action.header}</header>
      <main>{action.consent}</main>
    </>
  )
}

// Security: "Install & enable" approves what this page shows, so a route left out is approved unseen.
it('shows a not-yet-installed plugin’s link routes once Install & enable is on', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(<Page />))

  expect(container.querySelector('header button')?.hasAttribute('disabled')).toBe(false)
  expect(container.querySelector('main')?.textContent).toContain('*.example.com')

  await act(async () => root.unmount())
  container.remove()
})
