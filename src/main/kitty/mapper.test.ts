import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { findKittyConfigPaths } from './discovery'
import { mapKittyToOrca } from './mapper'
import { parseKittyLines, type KittyConfig } from './parser'

function kittyConfig(content: string): KittyConfig {
  return { options: new Map(parseKittyLines(content)), unsupportedKeys: [] }
}

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'accepts a readable kitty.conf in a read-only directory only when explicitly selected',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'kitty-config-'))
    const systemDir = join(root, 'etc', 'kitty')
    const systemConfig = join(systemDir, 'kitty.conf')
    const userConfig = join(root, 'kitty', 'kitty.conf')
    try {
      await mkdir(systemDir, { recursive: true })
      await mkdir(join(root, 'kitty'))
      await writeFile(systemConfig, 'font_size 12', { mode: 0o444 })
      await writeFile(userConfig, 'font_size 14')
      await chmod(systemDir, 0o555)
      vi.stubEnv('XDG_CONFIG_HOME', undefined)
      vi.stubEnv('XDG_CONFIG_DIRS', `${join(root, 'etc')}:${root}`)

      vi.stubEnv('KITTY_CONFIG_DIRECTORY', systemDir)
      expect(await findKittyConfigPaths()).toEqual([systemConfig])

      vi.stubEnv('KITTY_CONFIG_DIRECTORY', undefined)
      expect(await findKittyConfigPaths()).toEqual([userConfig])
    } finally {
      vi.unstubAllEnvs()
      await chmod(systemDir, 0o700)
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('converts and rounds Kitty font size and averaged padding on Linux', () => {
  const config = kittyConfig('font_size 14\nwindow_padding_width 3 4.5 5 7.5')

  expect(mapKittyToOrca(config, 'linux').diff).toEqual({
    terminalFontSize: 18.7,
    terminalPaddingX: 8,
    terminalPaddingY: 5.3
  })
})

it('preserves Kitty points on Windows and macOS', () => {
  const windows = kittyConfig('font_size 12\nwindow_padding_width 4')
  const mac = kittyConfig('font_size 12.375\nwindow_padding_width 3 4.5 6 7.5')

  expect(mapKittyToOrca(windows, 'win32').diff).toEqual({
    terminalFontSize: 12,
    terminalPaddingX: 4,
    terminalPaddingY: 4
  })
  expect(mapKittyToOrca(mac, 'darwin').diff).toEqual({
    terminalFontSize: 12.375,
    terminalPaddingX: 6,
    terminalPaddingY: 4.5
  })
})

it('rejects an oversized Kitty font and the entire padding option if one axis exceeds the pixel limit', () => {
  const config = kittyConfig('font_size 80\nwindow_padding_width 400 6')

  expect(mapKittyToOrca(config, 'linux')).toEqual({
    diff: {},
    unsupportedKeys: ['font_size', 'window_padding_width']
  })
})
