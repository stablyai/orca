import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { formatCliUserFacingDetail } from './cli-user-facing-detail'

describe('formatCliUserFacingDetail in Traditional Chinese', () => {
  beforeAll(async () => {
    await setRendererUiLanguage('zh-Hant')
  })
  afterAll(async () => {
    await setRendererUiLanguage('en')
  })

  it('translates the main-process details that carry a path or distro', () => {
    expect(
      formatCliUserFacingDetail(
        '/usr/local/bin/orca does not point to the current Orca AppImage payload.'
      )
    ).toBe('/usr/local/bin/orca 未指向目前的 Orca AppImage 內容。')
    expect(
      formatCliUserFacingDetail(
        'Ubuntu is no longer an installed WSL distro, so nothing is registered in it.'
      )
    ).toBe('Ubuntu 已不再是已安裝的 WSL 發行版，因此其中沒有任何註冊項目。')
    expect(
      formatCliUserFacingDetail(
        'WSL (Ubuntu) did not respond in time. It may still be starting; refresh to try again.'
      )
    ).toBe('WSL（Ubuntu）未在時限內回應。它可能仍在啟動中；請重新整理後再試一次。')
  })
})
