import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { importGhosttyTheme } from './theme-mapping'

it('keeps each non-ASCII theme, and the id a saved one already has', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghostty-theme-identity-'))
  try {
    const importTheme = async (name: string, background: string, saved: unknown) => {
      const path = join(dir, name)
      await writeFile(path, `background = ${background}\nforeground = #ffffff\n`)
      const { diff } = await importGhosttyTheme(path, undefined, saved)
      return diff
    }
    const saved = {
      id: 'ghostty:theme',
      name: '樱花',
      source: 'ghostty',
      terminal: { background: '#220000', foreground: '#ffffff', red: '#aa0000' }
    }
    const added = await importTheme('暗夜', '#000011', [saved])
    const another = await importTheme('星河', '#001100', added.terminalCustomThemes)
    const updated = await importTheme('樱花', '#110000', another.terminalCustomThemes)

    expect(added.terminalThemeDark).not.toBe('custom:ghostty:theme')
    expect(updated.terminalThemeDark).toBe('custom:ghostty:theme')
    expect(
      updated.terminalCustomThemes?.map(({ name, terminal }) => [name, terminal.background])
    ).toEqual([
      ['樱花', '#110000'],
      ['暗夜', '#000011'],
      ['星河', '#001100']
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
