import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parsePluginImageUrl } from '../../../shared/plugins/images/plugin-image-url'
import { recordPluginDevEdit } from '../development/plugin-dev-revision'
import { resolvePluginThemeBackground } from './plugin-theme-background-image'

it('gives a dev theme background new URLs after a dev edit that still name the served slots', () => {
  const rootDir = join(tmpdir(), `orca-theme-background-${process.pid}`)
  const plugin = { pluginKey: 'acme.theme', isDev: true, contentHash: null, rootDir }
  const background = { path: 'images/a.webp', videoPath: 'images/a.mp4' }
  const before = resolvePluginThemeBackground(plugin, 0, background)
  recordPluginDevEdit(rootDir, 1)
  const after = resolvePluginThemeBackground(plugin, 0, background)

  expect(after?.url).not.toBe(before?.url)
  expect(after?.videoUrl).not.toBe(before?.videoUrl)
  expect(parsePluginImageUrl(after?.url ?? '')).toEqual({
    kind: 'installed',
    pluginKey: 'acme.theme',
    contentHash: 'dev',
    slot: 'theme-0'
  })
  expect(parsePluginImageUrl(after?.videoUrl ?? '')).toEqual({
    kind: 'installed',
    pluginKey: 'acme.theme',
    contentHash: 'dev',
    slot: 'theme-0-video'
  })
})
