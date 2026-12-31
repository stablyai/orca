import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { upsertPromotedSettingsInContent } from './codex-config-settings-upsert'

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

  it('skips only the update that would break or change a multiline inline table', () => {
    const content = [
      'model = "gpt-5"',
      'approval_policy = {',
      '  granular = { sandbox_approval = true, rules = true, mcp_elicitations = false },',
      '}',
      ''
    ].join('\n')
    const updates = new Map([
      ['approval_policy', '"on-request"'],
      ['model', '"gpt-5.5"']
    ])
    expect(upsertPromotedSettingsInContent(content, updates)).toBe(
      content.replace('"gpt-5"', '"gpt-5.5"')
    )

    // This edit would still parse, but it would change the model of the profile.
    const profile = 'profiles.work = {\n  model = "gpt-5-codex"\n}\n'
    expect(upsertPromotedSettingsInContent(profile, new Map([['model', '"gpt-5.5"']]))).toBe(
      profile
    )

    // An unfinished file is already broken, so its settings are still updated in place.
    const unfinished = content.replace(
      '\n}\n',
      '\nsandbox_mode = "read-only"\n[tui]\ntheme = "dark"\n'
    )
    const unfinishedUpdates = new Map([
      ['sandbox_mode', '"workspace-write"'],
      ['tui.theme', '"light"']
    ])
    expect(upsertPromotedSettingsInContent(unfinished, unfinishedUpdates)).toBe(
      unfinished.replace('"read-only"', '"workspace-write"').replace('"dark"', '"light"')
    )
  })

  it('skips a root scalar update that would collide with an existing table of the same name', () => {
    const updates = new Map([
      ['model', '"gpt-5.2"'],
      ['tui.theme', '"dark"']
    ])

    expect(parseToml(upsertPromotedSettingsInContent('[model]\nx = 1\n', updates))).toEqual({
      model: { x: 1 },
      tui: { theme: 'dark' }
    })
    expect(parseToml(upsertPromotedSettingsInContent('["model"]\nx = 1\n', updates))).toEqual({
      model: { x: 1 },
      tui: { theme: 'dark' }
    })
    expect(parseToml(upsertPromotedSettingsInContent('[[model]]\nx = 1\n', updates))).toEqual({
      model: [{ x: 1 }],
      tui: { theme: 'dark' }
    })

    const granular = [
      '[approval_policy.granular]',
      'sandbox_approval = true',
      'rules = false',
      'mcp_elicitations = true',
      ''
    ].join('\n')
    const approvalUpdates = new Map([
      ['approval_policy', '"on-request"'],
      ['tui.theme', '"dark"']
    ])
    expect(parseToml(upsertPromotedSettingsInContent(granular, approvalUpdates))).toEqual({
      approval_policy: {
        granular: { sandbox_approval: true, rules: false, mcp_elicitations: true }
      },
      tui: { theme: 'dark' }
    })
  })

  it('skips a root scalar update that would collide with a preamble dotted-key table', () => {
    const content = 'model.name = "custom"\r\n'
    const updates = new Map([
      ['model', '"gpt-5.2"'],
      ['approval_policy', '"on-request"']
    ])

    expect(parseToml(upsertPromotedSettingsInContent(content, updates))).toEqual({
      model: { name: 'custom' },
      approval_policy: 'on-request'
    })
  })
})
