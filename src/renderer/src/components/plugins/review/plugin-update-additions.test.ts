import { expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { pluginUpdateAccessGrowth } from '#shared/plugins/approval/plugin-update-access-growth'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'
import { pluginUpdateAdditions } from './plugin-update-additions'

const t: Translate = (_key, fallback) => fallback

const manifest = (handlers: string[]) =>
  pluginManifestSchema.parse({
    manifestVersion: 2,
    id: 'player',
    publisher: 'samples',
    name: 'Player',
    version: '1.0.0',
    execution: 'trusted-worker',
    main: 'worker.js',
    engines: { orca: '>=1.4.328' },
    capabilities: handlers.map((handler) => ({ kind: 'cli:request', handler }))
  })

it('names every grant main compared, even when the installed manifest read since differs', () => {
  const target = manifest(['player.pause', 'player.status'])
  // Main compared against a version with neither handler; a replacement then installed one with pause.
  const accessGrowth = pluginUpdateAccessGrowth(manifest([]), target)
  const { lines } = pluginUpdateAdditions(
    { manifest: target, accessGrowth },
    manifest(['player.pause']),
    t
  )
  expect(lines.filter((line) => line.includes('player.pause'))).toHaveLength(1)
  expect(lines.filter((line) => line.includes('player.status'))).toHaveLength(1)
})

it('still names new grants from an older host that sends only their kinds', () => {
  const target = manifest([])
  const { lines } = pluginUpdateAdditions(
    {
      manifest: target,
      accessGrowth: {
        capabilities: ['terminal:send'],
        execution: null,
        contributions: []
      }
    },
    null,
    t
  )
  expect(lines).toHaveLength(1)
})
