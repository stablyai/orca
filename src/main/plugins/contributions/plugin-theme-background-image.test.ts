import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { parsePluginImageUrl } from '../../../shared/plugins/images/plugin-image-url'
import { resolvePluginThemeBackground } from './plugin-theme-background-image'

const background = { path: 'images/a.webp', videoPath: 'images/a.mp4' }
it('changes a dev background URL when its file changes, not on unrelated saves', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'orca-theme-background-'))
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
  await mkdir(join(rootDir, 'images'))
  await writeFile(join(rootDir, 'images/a.webp'), 'one')
  await writeFile(join(rootDir, 'images/a.mp4'), 'video')
  const plugin = { pluginKey: 'acme.theme', isDev: true, contentHash: null, rootDir }
  const before = await resolvePluginThemeBackground(plugin, 0, background)

  await writeFile(join(rootDir, 'panel.tsx'), 'unrelated')
  expect(await resolvePluginThemeBackground(plugin, 0, background)).toEqual(before)

  await writeFile(join(rootDir, 'images/a.webp'), 'two!')
  const after = await resolvePluginThemeBackground(plugin, 0, background)
  expect(after?.url).not.toBe(before?.url)
  expect(after?.videoUrl).toBe(before?.videoUrl)
  expect(parsePluginImageUrl(after?.url ?? '')).toEqual({
    kind: 'installed',
    pluginKey: 'acme.theme',
    contentHash: 'dev',
    slot: 'theme-0'
  })
  expect(parsePluginImageUrl(after?.videoUrl ?? '')).toMatchObject({ slot: 'theme-0-video' })
})
