// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import {
  getRendererLanguageDetection,
  setRendererLanguageDetection
} from '../../../shared/i18n/ui-locale'
import { pluginLanguageResourceId } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import { previousUiLanguageLocale } from '../components/languages/previous-ui-language-name'
import {
  getIntlLocale,
  setRendererPluginLanguagePacks,
  setRendererUiLanguage,
  toHtmlLang
} from './i18n'

const initialDetection = getRendererLanguageDetection()

afterEach(async () => {
  setRendererLanguageDetection(initialDetection)
  setRendererPluginLanguagePacks([])
  await setRendererUiLanguage('en')
})

describe('document html lang sync', () => {
  it('qualifies bare zh as zh-Hans while preserving other BCP-47 tags', () => {
    expect(toHtmlLang('zh')).toBe('zh-Hans')
    expect(toHtmlLang('ZH')).toBe('zh-Hans')
    expect(toHtmlLang('zh-Hant')).toBe('zh-Hant')
    expect(toHtmlLang('zh-CN')).toBe('zh-CN')
    expect(toHtmlLang('ja')).toBe('ja')
    expect(toHtmlLang('en')).toBe('en')
  })

  it('syncs documentElement.lang across built-in UI language changes', async () => {
    await setRendererUiLanguage('zh')
    expect(document.documentElement.lang).toBe('zh-Hans')
    await setRendererUiLanguage('zh-Hant')
    expect(document.documentElement.lang).toBe('zh-Hant')
    await setRendererUiLanguage('ja')
    expect(document.documentElement.lang).toBe('ja')
    await setRendererUiLanguage('ko')
    expect(document.documentElement.lang).toBe('ko')
    await setRendererUiLanguage('en')
    expect(document.documentElement.lang).toBe('en')
  })

  it('syncs documentElement.lang for plugin language packs and locale updates', async () => {
    const id = 'plugin:acme.pack/it' as const
    const makePack = (locale: string) => ({
      id,
      resourceLanguage: pluginLanguageResourceId(id),
      pluginKey: 'acme.pack',
      locale,
      catalog: {},
      coverage: 100
    })

    setRendererPluginLanguagePacks([makePack('it')])
    await setRendererUiLanguage(id)
    expect(document.documentElement.lang).toBe('it')

    setRendererPluginLanguagePacks([makePack('zh')])
    expect(document.documentElement.lang).toBe('zh-Hans')

    // Valid BCP-47 tags unsupported by Intl.DateTimeFormat must keep their HTML lang without losing the formatting fallback.
    const latinId = 'plugin:acme.pack/la' as const
    setRendererPluginLanguagePacks([
      {
        id: latinId,
        resourceLanguage: pluginLanguageResourceId(latinId),
        pluginKey: 'acme.pack',
        locale: 'la',
        catalog: {},
        coverage: 100
      }
    ])
    await setRendererUiLanguage(latinId)
    expect(document.documentElement.lang).toBe('la')
    expect(getIntlLocale()).toBe('en')

    setRendererPluginLanguagePacks([])
    expect(document.documentElement.lang).toBe('en')
  })

  it('resolves System locale for the switch-back label', () => {
    setRendererLanguageDetection({
      detectedTag: 'zh-CN',
      status: 'supported',
      locale: 'zh',
      source: 'native'
    })
    expect(toHtmlLang(previousUiLanguageLocale('system'))).toBe('zh-Hans')

    setRendererLanguageDetection({
      detectedTag: 'xx-YY',
      status: 'unsupported',
      locale: 'en',
      source: 'native'
    })
    expect(toHtmlLang(previousUiLanguageLocale('system'))).toBe('en')
  })
})
