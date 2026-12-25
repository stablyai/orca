import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ghosttyThemeFileName, importGhosttyTheme } from './theme-mapping'

it('keeps a literal backslash in a POSIX theme file name', () => {
  expect(ghosttyThemeFileName('/home/me/.config/ghostty/themes/My\\Theme', 'linux')).toBe(
    'My\\Theme'
  )
})

it('splits a Windows-spelled theme file path', () => {
  expect(ghosttyThemeFileName('C:\\Users\\me\\AppData\\ghostty\\themes\\Dracula', 'win32')).toBe(
    'Dracula'
  )
})

it('updates only the named Ghostty theme when two names share the saved id slug', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghostty-themes-'))
  try {
    const cherry = join(dir, '樱花')
    const night = join(dir, '暗夜')
    await writeFile(cherry, 'background = #220000')
    await writeFile(night, 'background = #000022')
    const first = await importGhosttyTheme(cherry, undefined, [])
    const pair = await importGhosttyTheme(
      `dark:${cherry},light:${night}`,
      undefined,
      first.diff.terminalCustomThemes
    )
    await writeFile(night, 'background = #000011')
    const updated = await importGhosttyTheme(night, undefined, pair.diff.terminalCustomThemes)
    expect(
      updated.diff.terminalCustomThemes?.map(({ id, name, terminal }) => [
        id,
        name,
        terminal.background
      ])
    ).toEqual([
      ['ghostty:theme', '樱花', '#220000'],
      ['ghostty:theme-2', '暗夜', '#000011']
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('updates the exactly named theme when a saved name differs only by Unicode form', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghostty-themes-'))
  try {
    const composed = join(dir, 'Caf\u00e9')
    const decomposed = join(dir, 'other', 'Cafe\u0301')
    await mkdir(join(dir, 'other'))
    await writeFile(composed, 'background = #110000')
    await writeFile(decomposed, 'background = #000011')
    // Older versions matched by slug, so separate imports saved both spellings.
    const saved = [
      ...((await importGhosttyTheme(composed, undefined, [])).diff.terminalCustomThemes ?? []),
      ...((await importGhosttyTheme(decomposed, undefined, [])).diff.terminalCustomThemes ?? [])
    ]
    await writeFile(decomposed, 'background = #0000ff')
    const updated = await importGhosttyTheme(decomposed, undefined, saved)
    expect(
      updated.diff.terminalCustomThemes?.map(({ id, name, terminal }) => [
        id,
        name,
        terminal.background
      ])
    ).toEqual([
      ['ghostty:caf', 'Caf\u00e9', '#110000'],
      ['ghostty:cafe', 'Cafe\u0301', '#0000ff']
    ])
    expect(updated.diff.terminalThemeDark).toBe('custom:ghostty:cafe')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
