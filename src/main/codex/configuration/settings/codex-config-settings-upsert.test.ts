import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import {
  upsertPromotedSettingsInContent,
  upsertTableSettingsInContent
} from './codex-config-settings-upsert'

describe('upsertTableSettingsInContent dotted multiline values', () => {
  it('inserts new dotted keys after a multiline dotted array rather than inside it', () => {
    const content = [
      'tui.status_line = [',
      '  "model",',
      '  "git-branch"',
      ']',
      '',
      '[projects."/repo"]',
      'trust_level = "trusted"',
      ''
    ].join('\n')

    const result = upsertPromotedSettingsInContent(content, new Map([['tui.theme', '"dark"']]))

    expect(result).toBe(
      [
        'tui.status_line = [',
        '  "model",',
        '  "git-branch"',
        ']',
        'tui.theme = "dark"',
        '',
        '[projects."/repo"]',
        'trust_level = "trusted"',
        ''
      ].join('\n')
    )
    expect(parseToml(result)).toEqual({
      tui: { status_line: ['model', 'git-branch'], theme: 'dark' },
      projects: { '/repo': { trust_level: 'trusted' } }
    })
  })

  it('inserts new dotted keys after a multiline dotted string rather than inside the string', () => {
    const content = ['features.note = """', 'line 1', 'line 2', '"""', ''].join('\n')

    const result = upsertTableSettingsInContent(
      content,
      'features',
      new Map([['daemon_auto_start', 'false']])
    )

    expect(result).toBe(
      [
        'features.note = """',
        'line 1',
        'line 2',
        '"""',
        'features.daemon_auto_start = false',
        ''
      ].join('\n')
    )
    expect(parseToml(result)).toEqual({
      features: { note: 'line 1\nline 2\n', daemon_auto_start: false }
    })
  })

  it('does not advance past an unrelated multiline value that follows the last matching dotted key', () => {
    const content = ['tui.theme = "dark"', 'other = [', '  "a",', '  "b"', ']', ''].join('\n')

    const result = upsertPromotedSettingsInContent(
      content,
      new Map([['tui.status_line_use_colors', 'true']])
    )

    expect(result).toBe(
      [
        'tui.theme = "dark"',
        'tui.status_line_use_colors = true',
        'other = [',
        '  "a",',
        '  "b"',
        ']',
        ''
      ].join('\n')
    )
    expect(parseToml(result)).toEqual({
      tui: { theme: 'dark', status_line_use_colors: true },
      other: ['a', 'b']
    })
  })

  it('preserves CRLF line endings when inserting after a multiline dotted array', () => {
    const content = ['tui.status_line = [', '  "model"', ']', ''].join('\r\n')

    const result = upsertPromotedSettingsInContent(content, new Map([['tui.theme', '"dark"']]))

    expect(result).toBe(
      ['tui.status_line = [', '  "model"', ']', 'tui.theme = "dark"', ''].join('\r\n')
    )
    expect(parseToml(result)).toEqual({ tui: { status_line: ['model'], theme: 'dark' } })
  })
})
