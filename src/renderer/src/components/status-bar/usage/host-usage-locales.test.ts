import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('provides host-view labels and reset-credit plural forms in every supported locale', () => {
  const directory = new URL('../../../i18n/locales/', import.meta.url)
  const files = readdirSync(directory).filter((name) => name.endsWith('.json'))
  expect(files).toHaveLength(11)
  for (const file of files) {
    const locale = file.replace(/\.json$/, '')
    const catalog = JSON.parse(readFileSync(new URL(file, directory), 'utf8'))
    for (const key of [
      'notSelected',
      'offline',
      'connecting',
      'thisComputer',
      'unknownAccount',
      'stale',
      'awaitingRefresh',
      'creditsAwaitingRefresh',
      'selectionUpdating',
      'selectionUnavailable'
    ]) {
      expect(catalog.usage.allHosts[key], `${locale}: allHosts.${key}`).toBeTruthy()
    }
    expect(catalog.usage.allHosts.awaitingRefresh).toContain('{{windows}}')
    for (const key of ['aria', 'all', 'allTooltip', 'focused', 'focusedTooltip']) {
      expect(catalog.usage.hostView[key], `${locale}: hostView.${key}`).toBeTruthy()
    }
    const tooltip = catalog.auto.components.status.bar.tooltip
    for (const category of new Intl.PluralRules(locale).resolvedOptions().pluralCategories) {
      expect(
        tooltip[`rateLimitResetsAvailable_${category}`],
        `${locale}: plural ${category}`
      ).toBeTruthy()
    }
  }
})
