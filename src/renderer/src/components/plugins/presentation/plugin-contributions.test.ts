import { expect, it } from 'vitest'
import { pluginContributionSummary } from '#shared/plugins/contributions/plugin-contribution-summary'
import { parseHostPluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import {
  describePluginContributions,
  manifestContributionSource,
  summaryContributionSource
} from './plugin-contributions'

const parsed = parseHostPluginManifest({
  manifestVersion: 2,
  id: 'usage-example',
  name: 'Example',
  version: '1.0.0',
  engines: { orca: '>=1.4.329' },
  execution: 'trusted-worker',
  main: 'main.mjs',
  contributes: { usageProviders: [{ id: 'quota', title: 'Example quota' }] }
})
if (!parsed.ok) {
  throw new Error(parsed.error)
}
const { manifest } = parsed

it('keeps a declared usage provider in installed or previewed manifest rows', () => {
  expect(describePluginContributions(manifestContributionSource(manifest))).toMatchObject([
    { kind: 'usageProviders', title: 'Example quota' }
  ])
})

it('preserves usage providers when a catalog supplies only the contribution summary', () => {
  const summary = pluginContributionSummary(manifest)
  expect(describePluginContributions(summaryContributionSource(summary))).toMatchObject([
    { kind: 'usageProviders', title: 'Example quota' }
  ])
})
