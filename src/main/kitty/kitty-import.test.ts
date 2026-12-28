import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { mapKittyToOrca } from './mapper'
import { loadKittyConfig } from './parser'

it('reapplies an included config in order and stops an active include cycle', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-kitty-repeated-include-'))
  const entry = path.join(dir, 'kitty.conf')
  const included = path.join(dir, 'font.conf')
  try {
    await writeFile(entry, 'include font.conf\nfont_size 14\ninclude font.conf\n')
    await writeFile(included, 'include kitty.conf\nfont_size 12\n')

    const { config, readPaths } = await loadKittyConfig(entry, dir)
    const imported = mapKittyToOrca(config, false)

    expect(imported).toEqual({ diff: { terminalFontSize: 12 }, unsupportedKeys: [] })
    expect(readPaths).toEqual([entry, included])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
