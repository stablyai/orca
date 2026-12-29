import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { withDisambiguatedPluginNames } from './plugin-name-disambiguation'

function createTranslate(translations: Record<string, string>): Translate {
  return (key, fallback, options) => {
    if (key === 'auto.components.plugins.pluginNameDisambiguation.nameWithPublisher') {
      const values = options as Record<string, unknown> | undefined
      return `${String(values?.value0 ?? '')} (${String(values?.value1 ?? '')})`
    }
    return translations[fallback] ?? fallback
  }
}

describe('withDisambiguatedPluginNames', () => {
  it('does not set nameShowsPublisher when an official plugin name is only translated', () => {
    const t = createTranslate({ 'Code Review': 'Revue de code' })
    const result = withDisambiguatedPluginNames(
      {
        installed: [
          {
            pluginKey: 'orca.code-review',
            name: 'Code Review',
            publisher: 'orca',
            official: true
          }
        ],
        available: [
          {
            pluginKey: 'orca.docs',
            name: 'Code Review',
            publisher: 'orca',
            official: true
          }
        ]
      },
      t
    )

    expect(result.installed[0]).toMatchObject({ name: 'Revue de code' })
    expect(result.installed[0]?.nameShowsPublisher).toBeUndefined()
    expect(result.available[0]).toMatchObject({ name: 'Revue de code' })
    expect(result.available[0]?.nameShowsPublisher).toBeUndefined()
  })

  it('sets nameShowsPublisher only on clashing non-official plugins', () => {
    const t = createTranslate({ 'Code Review': 'Revue de code' })
    const result = withDisambiguatedPluginNames(
      {
        installed: [
          {
            pluginKey: 'orca.code-review',
            name: 'Code Review',
            publisher: 'orca',
            official: true
          }
        ],
        available: [
          {
            pluginKey: 'acme.review',
            name: 'Revue de code',
            publisher: 'acme',
            official: false
          }
        ]
      },
      t
    )

    expect(result.installed[0]).toMatchObject({ name: 'Revue de code' })
    expect(result.installed[0]?.nameShowsPublisher).toBeUndefined()
    expect(result.available[0]).toMatchObject({
      name: 'Revue de code (acme)',
      nameShowsPublisher: true
    })
  })

  it('keeps unchanged entries as-is and disambiguates clashing community plugins', () => {
    const t = createTranslate({})
    const unique = {
      pluginKey: 'solo.helper',
      name: 'Helper',
      publisher: 'solo',
      official: false
    }
    const result = withDisambiguatedPluginNames(
      {
        installed: [
          unique,
          { pluginKey: 'acme.lint', name: 'Linter', publisher: 'acme', official: false }
        ],
        available: [
          { pluginKey: 'beta.lint', name: 'Linter', publisher: 'beta', official: false }
        ]
      },
      t
    )

    expect(result.installed[0]).toBe(unique)
    expect(result.installed[1]).toMatchObject({
      name: 'Linter (acme)',
      nameShowsPublisher: true
    })
    expect(result.available[0]).toMatchObject({
      name: 'Linter (beta)',
      nameShowsPublisher: true
    })
  })
})
