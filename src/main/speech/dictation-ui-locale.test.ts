import { afterEach, describe, expect, it } from 'vitest'
import { dictationUiLocale } from './dictation-ui-locale'
import { setSpeechServiceFactories } from './speech-runtime-service'

describe('dictationUiLocale', () => {
  afterEach(() => setSpeechServiceFactories(null))

  it("follows the host's system locale on every route", () => {
    setSpeechServiceFactories({
      createModelManager: () => {
        throw new Error('unused')
      },
      createSttService: () => {
        throw new Error('unused')
      },
      getSystemLocale: () => 'zh-TW'
    })
    expect(dictationUiLocale({ uiLanguage: 'system' })).toBe('zh-Hant')
  })
})
