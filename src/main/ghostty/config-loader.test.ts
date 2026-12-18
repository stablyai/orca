import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { loadGhosttyConfig } from './config-loader'
import { mapGhosttyToOrca } from './mapper'

it('imports nested Ghostty configs after the default configs in Ghostty load order', async () => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-ghostty-config-')))
  const legacy = path.join(directory, 'config')
  const modern = path.join(directory, 'config.ghostty')
  const appearance = path.join(directory, 'profile', 'appearance settings')
  const layout = path.join(directory, 'layout')
  const colors = path.join(directory, 'profile', 'colors')

  try {
    await mkdir(path.dirname(appearance))
    await writeFile(legacy, 'config-file = profile/discarded\n')
    await writeFile(
      modern,
      [
        'config-file =',
        'config-file = ?"profile/not installed"',
        'config-file = "profile/appearance settings"',
        'config-file = layout',
        'font-size = 12'
      ].join('\n')
    )
    await writeFile(
      appearance,
      'config-file = colors\nconfig-file = ../config.ghostty\nfont-size = 18\nforeground = #123456\n'
    )
    await writeFile(layout, 'font-size = 19\n')
    await writeFile(colors, 'font-size = 21\n')

    const { config, readPaths } = await loadGhosttyConfig([legacy, modern])
    expect(readPaths).toEqual([legacy, modern, appearance, layout, colors])
    expect(mapGhosttyToOrca(config.settings)).toEqual({
      diff: { terminalFontSize: 21, terminalColorOverrides: { foreground: '#123456' } },
      unsupportedKeys: []
    })
    expect(config.includeWarnings).toEqual(['config-file (config.ghostty already read)'])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'resolves relative includes from the targets of symlinked configs',
  async () => {
    const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-ghostty-symlink-')))
    const chosen = path.join(directory, 'config.ghostty')
    const main = path.join(directory, 'dotfiles', 'main')
    const linkedProfile = path.join(directory, 'dotfiles', 'appearance')
    const profile = path.join(directory, 'theme', 'profile')
    const colors = path.join(directory, 'theme', 'colors')

    try {
      await mkdir(path.dirname(main))
      await mkdir(path.dirname(profile))
      await writeFile(main, 'config-file = appearance\nfont-size = 12\n')
      await writeFile(profile, 'config-file = colors\nfont-size = 21\n')
      await writeFile(colors, 'foreground = #123456\n')
      await symlink(main, chosen)
      await symlink(profile, linkedProfile)

      const { config, readPaths } = await loadGhosttyConfig([chosen])
      expect(readPaths).toEqual([chosen, linkedProfile, colors])
      expect(mapGhosttyToOrca(config.settings).diff).toEqual({
        terminalFontSize: 21,
        terminalColorOverrides: { foreground: '#123456' }
      })
      expect(config.includeWarnings).toEqual([])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
)
