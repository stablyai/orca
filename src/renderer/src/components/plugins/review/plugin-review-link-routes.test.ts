import { expect, it } from 'vitest'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'
import { pluginReviewLinkRoutes } from './plugin-review-link-routes'

// Security: "Install & enable" approves what the page shows, so a route left out is approved unseen.
it('reads a not-yet-installed plugin’s link routes from the previewed manifest', () => {
  const linkRoutes = [{ hostname: '*.example.com', destination: 'orca-browser' }]
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 2,
    execution: 'declarative',
    id: 'routes',
    publisher: 'acme',
    name: 'Routes',
    version: '1.0.0',
    engines: { orca: '>=1.4.324' },
    capabilities: [],
    contributes: { linkRoutes }
  })

  expect(pluginReviewLinkRoutes(null, { manifest })).toEqual(linkRoutes)
})
