// Slot contract: a translated batchRow that breaks <branch/>/<reason/> silently falls back to English.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseBatchRowTemplate } from './preserved-branch-failure-rows'

// CLDR cardinal categories i18next resolves for each shipped locale.
const PLURAL_CATEGORIES: Record<string, readonly string[]> = {
  en: ['one', 'other'],
  de: ['one', 'other'],
  tr: ['one', 'other'],
  es: ['one', 'many', 'other'],
  fr: ['one', 'many', 'other'],
  pt: ['one', 'many', 'other'],
  ru: ['one', 'few', 'many', 'other'],
  ja: ['other'],
  ko: ['other'],
  zh: ['other'],
  'zh-Hant': ['other']
}

function branchRefusal(locale: string): Record<string, unknown> {
  const catalog: { workspaceDeletion?: { branchRefusal?: Record<string, unknown> } } = JSON.parse(
    readFileSync(new URL(`../../../../i18n/locales/${locale}.json`, import.meta.url), 'utf8')
  )
  return catalog.workspaceDeletion?.branchRefusal ?? {}
}

describe.each(Object.keys(PLURAL_CATEGORIES))('%s workspaceDeletion.branchRefusal', (locale) => {
  const copy = branchRefusal(locale)

  it('keeps exactly one bare <branch/> and <reason/> in batchRow', () => {
    expect(typeof copy.batchRow).toBe('string')
    expect(parseBatchRowTemplate(String(copy.batchRow))).not.toBeNull()
  })

  it('keeps {{branch}} and every plural form with {{count}}', () => {
    expect(String(copy.singleTitle)).toContain('{{branch}}')
    for (const key of ['batchNoneDeleted', 'moreCount']) {
      for (const category of PLURAL_CATEGORIES[locale]) {
        expect(String(copy[`${key}_${category}`]), `${key}_${category}`).toContain('{{count}}')
      }
    }
  })

  it.each([
    'notPending',
    'checkedOut',
    'moved',
    'hostAmbiguous',
    'hostMultiplePending',
    'projectUnavailable',
    'runtimeUnavailable',
    'folderWorkspace',
    'missingCommit',
    'invalidName',
    'unknown',
    'details',
    'retry'
  ])('translates %s', (key) => {
    expect(copy[key]).toMatch(/\S/)
  })
})
