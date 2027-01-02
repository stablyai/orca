import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { resolvePluginThemeBackground } from './plugin-theme-background-image'

const background = { path: 'images/a.webp', videoPath: 'images/a.mp4' }

it.skipIf(process.platform === 'win32')(
  'returns missing version without leaking metadata for symlinks escaping plugin root',
  async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-theme-bg-escape-'))
    onTestFinished(() => rm(base, { recursive: true, force: true }))
    const rootDir = join(base, 'plugin')
    const outsideFile = join(base, 'secret.webp')
    await mkdir(join(rootDir, 'images'), { recursive: true })
    await writeFile(outsideFile, 'outside-secret-bytes')
    await symlink(outsideFile, join(rootDir, 'images/a.webp'))
    await symlink(outsideFile, join(rootDir, 'images/a.mp4'))

    const plugin = { pluginKey: 'acme.theme', isDev: true, contentHash: null, rootDir }
    const resolved = await resolvePluginThemeBackground(plugin, 0, background)
    expect(resolved?.url).toMatch(/\?v=missing$/)
    expect(resolved?.videoUrl).toMatch(/\?v=missing$/)
  }
)

it('forwards chatOpacity on resolved plugin theme backgrounds', async () => {
  const plugin = {
    pluginKey: 'acme.theme',
    isDev: false,
    contentHash: 'deadbeef',
    rootDir: '/unused'
  }
  const withChatOpacity = await resolvePluginThemeBackground(plugin, 0, {
    ...background,
    chatOpacity: 0.42
  })
  expect(withChatOpacity?.chatOpacity).toBe(0.42)

  const withoutChatOpacity = await resolvePluginThemeBackground(plugin, 0, background)
  expect(withoutChatOpacity).toBeDefined()
  expect(withoutChatOpacity?.url).toBe('orca-plugin-image://installed/acme.theme/deadbeef/theme-0')
  expect(withoutChatOpacity?.chatOpacity).toBeUndefined()
})
