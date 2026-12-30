import { describe, expect, it } from 'vitest'
import { createOrcaI18n } from '../../../../../../shared/i18n/orca-i18n-instance'
import { translate } from '@/i18n/i18n'
import jaCatalog from '@/i18n/locales/ja.json'
import ruCatalog from '@/i18n/locales/ru.json'
import { formatDiffLineCountsLabel } from './diff-line-counts'

// #61100 / #61560 acceptance: "12 additions, 3 deletions"; singular forms for 1; omit a zero count.
describe('formatDiffLineCountsLabel', () => {
  it.each([
    [0, 0, ''],
    [1, 0, '1 addition'],
    [0, 1, '1 deletion'],
    [12, 3, '12 additions, 3 deletions'],
    [1, 1, '1 addition, 1 deletion'],
    [1, 2, '1 addition, 2 deletions'],
    [2, 1, '2 additions, 1 deletion'],
    [2, 2, '2 additions, 2 deletions']
  ])('formats added=%i removed=%i as %j in English', (added, removed, expected) => {
    expect(formatDiffLineCountsLabel(added, removed, translate)).toBe(expected)
  })

  it('selects Russian one, few, and many CLDR plural forms', async () => {
    const { i18n, translate: ruTranslate } = createOrcaI18n({
      loadCatalog: () => undefined,
      englishResources: {}
    })
    i18n.addResourceBundle('ru', 'translation', ruCatalog)
    await i18n.changeLanguage('ru')

    expect(formatDiffLineCountsLabel(1, 0, ruTranslate)).toBe('1 добавление')
    expect(formatDiffLineCountsLabel(2, 0, ruTranslate)).toBe('2 добавления')
    expect(formatDiffLineCountsLabel(12, 3, ruTranslate)).toBe('12 добавлений, 3 удаления')
    expect(formatDiffLineCountsLabel(21, 5, ruTranslate)).toBe('21 добавление, 5 удалений')
  })

  it('uses locale-specific separator when joining counts', async () => {
    const { i18n, translate: jaTranslate } = createOrcaI18n({
      loadCatalog: () => undefined,
      englishResources: {}
    })
    i18n.addResourceBundle('ja', 'translation', jaCatalog)
    await i18n.changeLanguage('ja')

    expect(formatDiffLineCountsLabel(12, 3, jaTranslate)).toBe('12 行追加、3 行削除')
    expect(formatDiffLineCountsLabel(0, 1, jaTranslate)).toBe('1 行削除')
  })
})
