import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { TERMINAL_ANSI_COLOR_KEYS } from '../../shared/terminal-themes/terminal-custom-themes'
import { TERMINAL_THEME_CATALOG } from '../../shared/terminal-themes/terminal-theme-catalog'
import { importGhosttyTheme } from './theme-mapping'

async function importThemeFile(name: string, extraColors: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca-ghostty-'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  vi.stubEnv('XDG_CONFIG_HOME', root)
  const dir = join(root, 'ghostty', 'themes')
  await mkdir(dir, { recursive: true })
  const theme = TERMINAL_THEME_CATALOG[name]
  const lines = [
    `background = ${theme.background}`,
    `foreground = ${theme.foreground}`,
    ...TERMINAL_ANSI_COLOR_KEYS.map((key, index) => `palette = ${index}=${theme[key]}`),
    extraColors
  ]
  await writeFile(join(dir, name), lines.join('\n'))
  return (await importGhosttyTheme(name, undefined, [])).diff
}

it.each([
  ['cursor-color = #123456', { cursor: '#123456' }],
  ['cursor-text = #abcdef', { cursorAccent: '#abcdef' }],
  ['selection-background = #112233', { selectionBackground: '#112233' }],
  ['selection-foreground = #ffffff', { selectionForeground: '#ffffff' }]
] as const)('preserves Dracula with only %s changed', async (line, expected) => {
  const diff = await importThemeFile('Dracula', line)
  expect(diff.terminalThemeDark).toBe('custom:ghostty:dracula-ghostty')
  expect(diff.terminalCustomThemes?.[0].terminal).toMatchObject(expected)
})

it.each([
  'cursor-color = #528bff\ncursor-text = #282c34\nselection-background = #3e4451\nselection-foreground = #abb2bf',
  ''
])('reuses One Dark when optional colors match or are omitted (%s)', async (colors) => {
  const diff = await importThemeFile('One Dark', colors)
  expect(diff.terminalThemeDark).toBe('One Dark')
  expect(diff.terminalCustomThemes).toBeUndefined()
})
