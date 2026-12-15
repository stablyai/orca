import { afterEach, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { projectHostSetupStateCopy } from './project-host-setup-state-copy'

describe('projectHostSetupStateCopy', () => {
  afterEach(async () => {
    await setRendererUiLanguage('en')
  })

  it.each([
    [
      'not-set-up',
      'The project is not set up on the selected automation host.',
      '專案尚未在所選自動化主機上完成設定。'
    ],
    [
      'setting-up',
      'The project is still being set up on the selected automation host.',
      '專案仍在所選自動化主機上進行設定。'
    ],
    [
      'error',
      'Project setup failed on the selected automation host.',
      '專案在所選自動化主機上設定失敗。'
    ],
    [
      'unsupported',
      'The selected automation host does not support this project.',
      '所選自動化主機不支援此專案。'
    ]
  ])('maps %s setupState to localized runFailures copy', async (state, en, zhHant) => {
    expect(projectHostSetupStateCopy(state)).toBe(en)
    await setRendererUiLanguage('zh-Hant')
    expect(projectHostSetupStateCopy(state)).toBe(zhHant)
  })

  it('returns null for unknown states', () => {
    expect(projectHostSetupStateCopy('future-state')).toBeNull()
  })
})
