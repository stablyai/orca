import { describe, expect, it } from 'vitest'
import { normalizeDeprecatedCodexHookFeatureFlag } from './config-toml-deprecated-hook-flag'

describe('normalizeDeprecatedCodexHookFeatureFlag', () => {
  it.each(['[[skills.config]]', '[projects."/tmp/a]b"]'])(
    'ends the features table at %s',
    (header) => {
      const otherTable = `${header} # separate table\nhooks = true\n`
      expect(
        normalizeDeprecatedCodexHookFeatureFlag(`[features]\ncodex_hooks = false\n${otherTable}`)
      ).toBe(`[features]\nhooks = false\n${otherTable}`)
    }
  )

  it.each(['"""', "'''"])('preserves text inside %s multiline strings', (quote) => {
    const instructions = `instructions = ${quote}\n[features]\ncodex_hooks = true\n${quote}\n`
    const notes = `notes = ${quote}\nhooks = true\n[other]\ncodex_hooks = true\n${quote}\n`
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(
        `${instructions}[features]\n${notes}codex_hooks = false\n`
      )
    ).toBe(`${instructions}[features]\n${notes}hooks = false\n`)
  })

  it.each(['[ features ]', '["features"]'])('normalizes %s while preserving CRLF', (header) => {
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(`${header} # comment\r\n\tcodex_hooks\t= true # on`)
    ).toBe(`${header} # comment\r\n\thooks\t= true # on`)
  })

  it('drops multiline legacy values when an explicit hooks key exists', () => {
    const unchanged = '[other]\ncodex_hooks = true\n[features]\n"hooks" = false # keep\n'
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(`${unchanged}'codex_hooks' = [\n  true,\n]\n`)
    ).toBe(unchanged)
  })

  it('renames a quoted legacy key while preserving its quotes and spacing', () => {
    expect(normalizeDeprecatedCodexHookFeatureFlag('[features]\n "codex_hooks" \t= true\n')).toBe(
      '[features]\n "hooks" \t= true\n'
    )
  })

  it('normalizes the flag written as a root dotted key', () => {
    const otherTable = '[other]\nfeatures.codex_hooks = true\n'
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(
        `features . "codex_hooks" = false # off\nfeatures.web = true\n${otherTable}`
      )
    ).toBe(`features . "hooks" = false # off\nfeatures.web = true\n${otherTable}`)
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(
        `features.codex_hooks = true\nfeatures.hooks = false\n${otherTable}`
      )
    ).toBe(`features.hooks = false\n${otherTable}`)
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(
        '\uFEFFfeatures.hooks = false\nfeatures.codex_hooks = true\n'
      )
    ).toBe('\uFEFFfeatures.hooks = false\n')
    const instructions = 'instructions = """\r\nfeatures.codex_hooks = true\r\n"""\r\n'
    expect(
      normalizeDeprecatedCodexHookFeatureFlag(`${instructions}features.codex_hooks = false\r\n`)
    ).toBe(`${instructions}features.hooks = false\r\n`)
  })
})
