import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { i18n, translate } from '@/i18n/i18n'
import { botSidebarSearchAnnouncement } from './bot-sidebar-search-announcement'

// The shipped zh-Hant catalog, so the test covers its real join and plural forms.
const zhHantCatalog: Record<string, unknown> = JSON.parse(
  readFileSync(join(process.cwd(), 'src/renderer/src/i18n/locales/zh-Hant.json'), 'utf8')
)

beforeAll(() => {
  i18n.addResourceBundle('zh-Hant', 'translation', zhHantCatalog, true, true)
})

afterAll(() => {
  i18n.removeResourceBundle('zh-Hant', 'translation')
})

afterEach(async () => {
  await i18n.changeLanguage('en')
})

describe('botSidebarSearchAnnouncement', () => {
  it.each<[string, number, number, string, string]>([
    ['matches only', 3, 0, '3 matches', '3 個符合項目'],
    ['paused matches only', 0, 2, '2 paused matches', '2 個已暫停的機器人符合搜尋條件'],
    [
      'matches and paused matches',
      1,
      1,
      '1 match. 1 paused match',
      '1 個符合項目。1 個已暫停的機器人符合搜尋條件'
    ]
  ])('speaks %s in en and zh-Hant', async (_name, count, pausedCount, en, zhHant) => {
    expect(botSidebarSearchAnnouncement(count, pausedCount, translate)).toBe(en)
    await i18n.changeLanguage('zh-Hant')
    expect(botSidebarSearchAnnouncement(count, pausedCount, translate)).toBe(zhHant)
  })

  it('says there are no matches when nothing, paused or not, matched', () => {
    expect(botSidebarSearchAnnouncement(0, 0, translate)).toBe('No matches')
  })
})
