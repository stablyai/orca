import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EXTERNAL_LIVE_THEME_ID } from '../../shared/terminal-themes/external-palette-toml'
import {
  MAX_TERMINAL_CUSTOM_THEMES,
  type TerminalCustomTheme
} from '../../shared/terminal-themes/terminal-custom-themes'
import {
  mergeExternalLivePalette,
  resolveExternalPaletteCandidates
} from './external-palette-watcher'

function makeUserTheme(index: number): TerminalCustomTheme {
  return {
    id: `custom:user-${index}`,
    name: `User Theme ${index}`,
    source: 'manual',
    mode: 'dark',
    importedAt: '2026-01-01T00:00:00.000Z',
    terminal: {
      background: '#1a1b26',
      foreground: '#a9b1d6',
      blue: '#7aa2f7'
    }
  }
}

function makeLiveTheme(background: string): TerminalCustomTheme {
  return {
    id: EXTERNAL_LIVE_THEME_ID,
    name: 'System Palette',
    source: 'manual',
    mode: 'dark',
    sourceLabel: 'Omarchy',
    importedAt: '2026-01-01T00:00:00.000Z',
    terminal: {
      background,
      foreground: '#a9b1d6',
      blue: '#7aa2f7'
    }
  }
}

describe('mergeExternalLivePalette', () => {
  it('skips inserting external:live when already at MAX_TERMINAL_CUSTOM_THEMES user themes', () => {
    const userThemes = Array.from({ length: MAX_TERMINAL_CUSTOM_THEMES }, (_, i) =>
      makeUserTheme(i)
    )
    const merged = mergeExternalLivePalette(
      userThemes,
      makeLiveTheme('#11111b'),
      '2026-02-01T00:00:00.000Z'
    )

    expect(merged).toBeNull()
  })

  it('updates an existing external:live entry in place even when at MAX_TERMINAL_CUSTOM_THEMES', () => {
    const userThemes = Array.from({ length: MAX_TERMINAL_CUSTOM_THEMES - 1 }, (_, i) =>
      makeUserTheme(i)
    )
    const initial = [...userThemes, makeLiveTheme('#1a1b26')]
    const merged = mergeExternalLivePalette(
      initial,
      makeLiveTheme('#11111b'),
      '2026-02-01T00:00:00.000Z'
    )

    expect(merged).not.toBeNull()
    expect(merged).toHaveLength(MAX_TERMINAL_CUSTOM_THEMES)
    expect(merged?.at(-1)).toEqual({
      ...makeLiveTheme('#11111b'),
      importedAt: '2026-02-01T00:00:00.000Z'
    })
    expect(merged?.slice(0, -1).map((t) => t.id)).toEqual(userThemes.map((t) => t.id))
  })

  it('appends external:live when below capacity and skips unchanged palettes', () => {
    const userThemes = [makeUserTheme(0)]
    const live = makeLiveTheme('#1a1b26')
    const appended = mergeExternalLivePalette(userThemes, live, '2026-02-01T00:00:00.000Z')

    expect(appended).toHaveLength(2)
    expect(appended?.[1]?.id).toBe(EXTERNAL_LIVE_THEME_ID)
    expect(mergeExternalLivePalette(appended ?? [], live, '2026-02-02T00:00:00.000Z')).toBeNull()
  })
})

describe('resolveExternalPaletteCandidates', () => {
  it('reads Omarchy from $HOME/.config even when XDG dirs point elsewhere', () => {
    const env = { XDG_CONFIG_HOME: '/xdg/config', XDG_STATE_HOME: '/xdg/state' }
    const omarchy = resolveExternalPaletteCandidates('/home/u', env).find(
      (candidate) => candidate.sourceLabel === 'Omarchy'
    )

    expect(omarchy?.filePath).toBe(
      join('/home/u', '.config', 'omarchy', 'current', 'theme', 'colors.toml')
    )
  })
})
